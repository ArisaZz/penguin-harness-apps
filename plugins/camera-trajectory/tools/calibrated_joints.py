"""Use calibrated floor measurements and independent joint heatmaps to refine pose."""

import cv2
import numpy as np

from calibrated_constraints import supported_interpolation
from pose_crop import JOINTS, pose_patch
from subject_pose import forward
from temporal import gaussian

CV_AXES = np.array([1., -1., -1.])
YAW_OFFSETS = np.linspace(-.39, .39, 21)
JOINT_PAIRS = np.array([[1,2], [3,4], [6,5]])


def yaw_matrices(angles):
    c, s = np.cos(angles), np.sin(angles)
    zero = np.zeros(len(angles))
    return np.stack((np.c_[c,-s,zero], np.c_[s,c,zero], np.c_[zero,zero,np.ones(len(angles))]), axis=1)


YAW_MATRICES = yaw_matrices(YAW_OFFSETS)


def observe_joints(image, camera, model, crops=None):
    if crops is None:
        crops = pose_patch(image, camera)
    blob = crops[None, :3].astype(np.float32)/255-.5
    maps = forward(model, blob)[0][0]
    width = maps.shape[-1]
    flat = maps.reshape(len(JOINTS), -1)
    indices = flat.argmax(axis=1)
    ix, iy = indices % width, indices // width
    peak = flat[np.arange(len(flat)), indices]
    confidence = 1/np.exp(flat-peak[:, None]).sum(axis=1)
    xy = np.column_stack((ix, iy)).astype(float)
    # Interpolate local log likelihoods to avoid quantizing the joint rays.
    for axis, value in enumerate((ix, iy)):
        ids = np.flatnonzero((value>0)&(value<width-1))
        step = 1 if axis==0 else width
        left = flat[ids, indices[ids]-step]
        right = flat[ids, indices[ids]+step]
        curvature = np.maximum(.01, 2*peak[ids]-left-right)
        xy[ids, axis] += np.clip(.5*(right-left)/curvature, -.5, .5)
    rays = (xy+.5-width/2)*(.77/width)+[0., .14]
    pixels = rays*camera.diagonal()[:2]+camera[:2,2]
    h, w = image.shape[:2]
    valid = (xy>.55).all(axis=1)&(xy<width-1.55).all(axis=1)
    valid &= (pixels>6).all(axis=1)&(pixels<np.array([w,h])-6).all(axis=1)
    return np.c_[rays, np.ones(len(rays))], confidence*valid


def cross_section(rays, up, quality, camera_height, i, j, joint_height, width):
    confidence = min(quality[i], quality[j])
    pair = rays[[i, j]]
    vertical = pair@up
    if confidence<.10 or min(abs(vertical))<.11 or np.prod(vertical)<=0:
        return None
    # Intersect both rays with a horizontal plane of unit vertical offset.
    offset = pair[0]/vertical[0]-pair[1]/vertical[1]
    span = np.linalg.norm(offset)
    if span<.045:
        return None
    joint_offset = np.copysign(width/span, joint_height-camera_height)
    height = joint_height-joint_offset
    if not .15<height<4.5 or abs(height-camera_height)>.66:
        return None
    return height, np.sign(joint_offset)*offset/span, confidence


def joint_observations(positions, observed, samples, size):
    root_height = .89*size
    for index, floor, (rays, quality) in samples:
        if not observed[index]:
            continue
        gravity, tile_height, _ = floor
        if not .2<tile_height<18:
            continue
        up = gravity*CV_AXES
        height = root_height+positions[index,2]
        hips = cross_section(rays, up, quality, height, 1, 2, .855*size, .206*size)
        shoulders = cross_section(rays, up, quality, height, 3, 4, 1.26*size, .348*size)
        if hips is not None or shoulders is not None:
            yield index, tile_height, up, rays, quality, hips, shoulders


def joint_correction(position, attitude, observation, tile_scale, size):
    _, tile_height, up, rays, quality, hips, shoulders = observation
    height = tile_height*tile_scale
    vertical = rays@up
    roots = []
    if abs(vertical[0])>.15 and quality[0]>.15:
        roots.append((.89*size-height)*rays[0]/vertical[0])
    if hips is not None and min(abs(vertical[1:3]))>.15:
        center = np.mean(rays[1:3]/vertical[1:3,None], axis=0)
        roots.append((.855*size-height)*center+.035*size*up)
    if not roots:
        return None
    root = np.mean(roots, axis=0)
    if not .65<root[2]<9.5:
        return None
    orientation = attitude
    lateral = [part[1]*part[2] for part in (hips, shoulders)
               if part is not None and abs(height-part[0])<.26*size]
    rotation = np.zeros(3)
    if lateral:
        right = np.sum(lateral, axis=0)
        right -= (up@right)*up
        length = np.linalg.norm(right)
        if length>1e-7:
            right /= length
            basis = np.stack((right, np.cross(up, right), up))*CV_AXES
            change = cv2.Rodrigues(basis@attitude.T)[0].ravel()
            if np.linalg.norm(change)<.35:
                orientation, rotation = basis, change
    translation = -orientation@(CV_AXES*root)-position
    if np.linalg.norm(translation)>=.68:
        return None
    return np.r_[translation, rotation]


def refine_joints(positions, attitudes, observed, samples, size, fps, stationary):
    measurements = list(joint_observations(positions, observed, samples, size))
    if len(measurements)<5:
        return positions, attitudes, 0
    scales = np.array([part[0]/row[1] for row in measurements for part in row[-2:] if part is not None])
    use = (scales>.13)&(scales<.75)
    if len(scales)<7 or use.sum()<6:
        return positions, attitudes, 0
    typical = np.median(scales[use])
    use &= abs(scales-typical)<.18*typical
    if use.sum()<max(6,.6*len(scales)):
        return positions, attitudes, 0
    scale = np.median(scales[use])
    points, changes = [], []
    for measurement in measurements:
        index = measurement[0]
        shift = joint_correction(positions[index], attitudes[index], measurement, scale, size)
        if shift is not None:
            points.append(index)
            changes.append(shift)
    if len(points)<5:
        return positions, attitudes, 0
    correction = supported_interpolation(np.array(points), np.array(changes), len(positions), fps)
    if not stationary:
        positions = positions+.76*correction[:,:3]
    attitudes = np.array([cv2.Rodrigues(.80*step)[0]@r for r, step in zip(attitudes, correction[:,3:], strict=True)])
    return positions, attitudes, len(points)


def measured_yaw(rays, quality, attitude, position, size):
    pair_quality = quality[JOINT_PAIRS].min(axis=1)
    best_support = pair_quality[:2].max()
    if best_support<.13:
        return None
    weights = np.clip((pair_quality-.10)/.18, 0, 1)*[1., .55, .22]
    first, second = JOINT_PAIRS.T
    observed = rays[first,:2]-rays[second,:2]
    sensor = attitude*CV_AXES
    root = -sensor.T@position
    if root[2]<.8:
        return None
    # Compare bilateral spans so a yaw update cannot improve the score by moving the pelvis ray.
    reprojection = ((JOINTS*size)@YAW_MATRICES)@sensor+root
    projection = reprojection[:,:,:2]/np.maximum(.25,reprojection[:,:,2:])
    spans = projection[:,first]-projection[:,second]
    residual = np.linalg.norm(spans-observed[None], axis=2)
    cost = np.sum(weights*np.sqrt(.008**2+residual**2), axis=1)+.012*YAW_OFFSETS**2
    chosen = int(np.argmin(cost))
    if abs(YAW_OFFSETS[chosen])>.34 or cost[chosen]>.031:
        return None
    if np.max(np.linalg.norm(spans[-1,:2]-spans[0,:2], axis=1))<.013:
        return None
    confidence = np.clip((np.clip(best_support, .12, .5)-.10)/.15, .12, 1.)
    return YAW_OFFSETS[chosen], confidence


def refine_joint_yaw(positions, attitudes, observed, samples, size, fps, stationary):
    if len(samples)<6:
        return positions, attitudes, 0
    changes, confidence = np.zeros(len(positions)), np.zeros(len(positions))
    for i, (rays, quality) in samples:
        if observed[i] and np.isfinite(rays).all():
            match = measured_yaw(rays, quality, attitudes[i], positions[i], size)
            if match is not None:
                changes[i], confidence[i] = match
    if np.count_nonzero(confidence)<6:
        return positions, attitudes, 0
    window = max(1.,.20*fps)
    support = gaussian(confidence[:,None],window).ravel()
    yaw = gaussian((changes*confidence)[:,None],window).ravel()/np.maximum(.08,support)
    yaw *= .75*np.clip(support/.24,0,1)
    rotation = yaw_matrices(yaw)
    if not stationary:
        positions = np.einsum("nij,nj->ni",rotation,positions)
    return positions, rotation@attitudes, int(np.count_nonzero(abs(yaw)>.013))
