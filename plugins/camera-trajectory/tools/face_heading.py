"""Recover proxy heading from independently observed head and nose rays."""

import numpy as np

from calibrated_joints import CV_AXES, yaw_matrices
from pose_crop import REFERENCE_HEIGHT
from subject_pose import sigmoid
from temporal import local_average

HEAD_CROP_EXTENT_M = .41
NOSE_OFFSET_M = .081


def decode_points(heatmaps):
    count, size, _ = heatmaps.shape
    flat = heatmaps.reshape(count, -1)
    index = flat.argmax(axis=1)
    channels = np.arange(count)
    x, y = index%size, index//size
    peak = flat[channels, index]
    result = []
    for coordinate, step in ((x, 1), (y, size)):
        low = flat[channels, np.maximum(0, index-step)]
        high = flat[channels, np.minimum(size*size-1, index+step)]
        curvature = np.maximum(.015, 2*peak-low-high)
        interior = (coordinate>0)&(coordinate<size-1)
        offset = np.where(interior, np.clip(.5*(high-low)/curvature, -.5, .5), 0.)
        result.append(coordinate+offset)
    return (np.asarray(result).T+.5)/size-.5


def observe_face(model, pixels, context, index):
    model.setInput(np.ascontiguousarray(pixels[:, :3]))
    heatmaps, estimates = model.forward(["heatmap", "depth_presence"])
    coordinates = decode_points(heatmaps[0])
    radius = 4*np.exp(context[6])
    rays = np.c_[context[:2]+coordinates*HEAD_CROP_EXTENT_M/radius, np.ones(2)]
    old_depth, old_head, old_nose, depth, head, nose, *direction = estimates.ravel()
    offset = np.log(radius)
    return np.r_[index, old_depth+offset, old_head, old_nose, rays.ravel(),
                 depth+offset, head, nose, direction]


def nose_direction(head, nose_ray, length):
    """Intersect the nose ray with the sphere around the observed head center."""
    projection = np.sum(nose_ray*head, axis=1)
    ray_norm = np.sum(nose_ray*nose_ray, axis=1)
    middle = projection/ray_norm
    miss = np.maximum(0., np.sum(head*head, axis=1)-projection*middle)
    # Use the front intersection. The nose visibility prediction rejects rear views.
    near = middle-np.sqrt(np.maximum(0., length**2-miss)/ray_norm)
    return nose_ray*near[:, None]-head, np.sqrt(miss)


def refine_face(data, position, rotation, samples):
    center, pose, count = reference_face(data, position, rotation, samples)
    if len(samples)<6:
        return center, pose, count
    targets = np.asarray([f["subject"]["aim_target"] for f in data["frames"]])
    deformation = np.percentile(np.linalg.norm(targets-np.median(targets,axis=0),axis=1),80)
    pitch = np.std(rotation[:, 2, 2])
    blend = np.clip((deformation-.10)/.06, 0., 1.)*np.clip((pitch-.08)/.11, 0., 1.)
    if blend<=.05:
        return center, pose, count
    size = data["subject_height_m"]/REFERENCE_HEIGHT
    face = np.asarray(samples)
    index = face[:, 0].astype(int)
    measured_depth = np.exp(np.clip(face[:, 10], -2., 3.))*size
    skull = measured_depth[:, None]*face[:, 4:7]
    length = NOSE_OFFSET_M*size
    projected, miss = nose_direction(skull, face[:, 7:10], length)
    measured = face[:, 13:16]
    measured /= np.maximum(.01, np.linalg.norm(measured, axis=1, keepdims=True))
    geometric = projected/length
    agreement = np.sum(measured*geometric, axis=1)
    # Near a tangent ray, the learned vector supplies the depth component.
    geometry_weight = .75*np.clip((.96-miss/length)/.26, 0., 1.)*np.clip((agreement-.66)/.26, 0., 1.)
    vector = geometry_weight[:, None]*geometric+(1-geometry_weight[:, None])*measured
    front = np.einsum("nij,nj->ni", pose[index], vector*CV_AXES)
    delta = -np.arctan2(front[:, 0], -front[:, 1])
    visible = np.asarray([f["subject"]["observed"] for f in data["frames"]])[index]
    distance = np.log(measured_depth/np.maximum(.25, np.linalg.norm(center[index],axis=1)))
    trust = sigmoid(face[:,11])*visible*np.clip((sigmoid(face[:,12])-.53)/.39, 0., 1.)
    trust *= np.clip((1.15-miss/length)/.3, .18, 1.)
    trust *= np.clip(1-abs(delta)/1.05, 0., 1.)*np.exp(-.5*(distance/.25)**2)
    fps = data["fps"]
    values, support = local_average(index, delta[:,None], trust, len(center), max(1., .14*fps))
    adjustment = .63*blend*values.ravel()/np.maximum(.92, support)
    corrected = yaw_matrices(adjustment)@pose
    center = np.einsum("nij,nj->ni", yaw_matrices(.85*adjustment), center)

    # The fitted chest target supplies a local estimate of head lean.
    head = targets[index]*(.625/.46)
    model_depth = np.sum((center[index]-head)*corrected[index,:,2],axis=1)
    depth_error = measured_depth-model_depth
    quality = visible*sigmoid(face[:,11])*np.clip((.46*size-abs(depth_error))/(.25*size), 0., 1.)
    values, support = local_average(index, depth_error[:,None], quality, len(center), max(1., .16*fps))
    center += .55*blend*values/np.maximum(.9, support)[:,None]*corrected[:,:,2]
    return center, corrected, max(count, int((abs(adjustment)>.012).sum()))


def reference_face(data, position, rotation, samples):
    if len(samples)<5:
        return position, rotation, 0
    face = np.asarray(samples)
    indices = face[:, 0].astype(int)
    seen = np.asarray([frame["subject"]["observed"] for frame in data["frames"]])
    size = data["subject_height_m"]/REFERENCE_HEIGHT
    depth = np.exp(np.clip(face[:, 1], -2., 3.))*size
    center = depth[:, None]*face[:, 4:7]
    length = NOSE_OFFSET_M*size
    direction, miss = nose_direction(center, face[:, 7:10], length)
    front = np.einsum("nij,nj->ni", rotation[indices], direction*CV_AXES)
    delta = -np.arctan2(front[:, 0], -front[:, 1])
    range_ratio = np.log(depth/np.maximum(.25, np.linalg.norm(position[indices], axis=1)))
    weight = sigmoid(face[:, 2])*seen[indices]
    weight *= np.clip((sigmoid(face[:, 3])-.56)/.36, 0., 1.)
    weight *= np.clip((.99-miss/length)/.30, 0., 1.)
    weight *= np.clip(1-abs(delta)/.63, 0., 1.)*np.exp(-.5*(range_ratio/.23)**2)
    values, support = local_average(indices, delta[:, None], weight, len(position), max(1., .15*data["fps"]))
    yaw = .80*values.ravel()/np.maximum(.65, support)
    count = int(np.count_nonzero(abs(yaw)>.012))
    if not count:
        return position, rotation, 0
    pose = yaw_matrices(yaw)@rotation
    center = np.einsum("nij,nj->ni", yaw_matrices(.91*yaw), position)
    return center, pose, count
