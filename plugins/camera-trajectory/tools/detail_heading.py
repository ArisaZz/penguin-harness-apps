"""Refine calibrated proxy heading with local image evidence."""

import cv2
import numpy as np

from calibrated_joints import CV_AXES, yaw_matrices
from face_heading import HEAD_CROP_EXTENT_M, observe_face, refine_face
from part_heading import corroborated_turn, refine_part_heading, view_support
from pose_crop import JOINTS, REFERENCE_HEIGHT
from subject_pose import load_network, sigmoid
from temporal import gaussian, local_average, smooth_with_velocity
from temporal_heading import motion_support, refine_sequence_heading

DETAIL_SIZE = 48
HEADING_PART_EXTENTS_M = (.46,.70,.61)


def heading_context(prediction):
    points = prediction[:len(JOINTS)*2].reshape(-1, 2)
    yaw = np.arctan2(prediction[26], prediction[27])+prediction[33]/3
    tilt = np.arcsin(np.clip(prediction[28], -.94, .94))+prediction[34]/3
    roll = prediction[35]/3
    radius = np.clip(prediction[40], np.log(1.05/4), np.log(9./4))
    return np.r_[points[5], points[0], tilt, roll, radius, np.sin(yaw), np.cos(yaw)].astype(np.float32)


def detail_pixels(image, k, information):
    radius = 4*np.exp(information[6])
    crops = []
    for center, extent in ((information[:2], HEAD_CROP_EXTENT_M), (information[2:4], .78)):
        crops.append(detail_crop(image, k, center, radius, extent))
    return np.concatenate(crops, axis=2).transpose(2, 0, 1)


def detail_crop(image, k, center, radius, extent):
    focal, principal = k.diagonal()[:2], k[:2, 2]
    scale = DETAIL_SIZE*radius/extent
    offset = DETAIL_SIZE*.5-scale*(center+principal/focal)
    affine = np.c_[np.diag(scale/focal), offset]
    return cv2.warpAffine(image, affine, (DETAIL_SIZE, DETAIL_SIZE), flags=cv2.INTER_LINEAR,
                          borderMode=cv2.BORDER_REPLICATE)


def observe_body_parts(model, image, camera, pixels, information, prediction, index):
    joints = prediction[:len(JOINTS)*2].reshape(len(JOINTS), 2)
    feet = joints[9:13].mean(axis=0)
    crop = detail_crop(image, camera, feet, 4*np.exp(information[6]), .66)
    geometry = np.r_[information[:4], feet, information[4:7]].astype(np.float32)
    parts = np.concatenate((pixels, crop.transpose(2, 0, 1)), axis=0)
    model.setInput(parts[None].astype(np.float32)/255-.5, "parts")
    model.setInput(geometry[None], "geometry")
    return np.r_[index, model.forward().ravel(), information[2:4], information[6]]


def heading_part_inputs(image, camera, information, prediction):
    joints = prediction[:2*len(JOINTS)].reshape(-1,2)
    centers = np.array([information[:2],joints[3:5].mean(axis=0),
                        .65*information[2:4]+.35*joints[1:3].mean(axis=0)])
    radius = 4*np.exp(information[6])
    crops = [detail_crop(image,camera,center,radius,extent)
             for center,extent in zip(centers,HEADING_PART_EXTENTS_M,strict=True)]
    return np.concatenate(crops,axis=2).transpose(2,0,1),np.r_[centers.ravel(),information[[4,5,6]]]


class PartHeadingObservations:
    def __init__(self, reflect=False):
        self.model = None
        self.samples = []
        self.reflect = reflect

    def observe(self, index, image, camera, prediction, information=None):
        if self.model is None:
            self.model, _ = load_network("calibrated-part-heading.onnx")
        if information is None:
            information = heading_context(prediction)
        crops, geometry = heading_part_inputs(image, camera, information, prediction)
        images, context = crops[None], geometry[None]
        if self.reflect:
            images = np.stack((crops, crops[:, :, ::-1]))
            context = np.stack((geometry, geometry*[-1,1,-1,1,-1,1,1,-1,1]))
        self.model.setInput(np.ascontiguousarray(images, dtype=np.float32)/255-.5, "crops")
        self.model.setInput(context.astype(np.float32), "geometry")
        output = self.model.forward().reshape(-1, 4)
        right, quality = output[0, :3], sigmoid(output[0, 3])
        if self.reflect:
            mirrored, confidence = output[1, :3], sigmoid(output[1, 3])
            right = right/max(.04, np.linalg.norm(right))
            mirrored = mirrored*[1.,-1.,-1.]/max(.04, np.linalg.norm(mirrored))
            agreement = np.clip((right@mirrored-.1)/.78, 0., 1.)
            right = quality*right+confidence*mirrored
            quality = .5*(quality+confidence)*agreement
        observation = np.r_[index, right, quality]
        if np.isfinite(observation).all():
            self.samples.append(observation)


def write_pose(data, position, rotation, quaternion):
    k = data["intrinsics"]
    dimensions = np.array([k["width"], k["height"]])
    focal, principal = np.array([k["fx"], k["fy"]]), np.array([k["cx"], k["cy"]])
    sensor = -np.einsum("ni,nij->nj", position, rotation)
    depth = np.maximum(.25, -sensor[:, 2])
    pixels = (sensor[:, :2]*[1., -1.]/depth[:, None]*focal+principal)/dimensions
    previous = None
    for frame, xyz, basis, uv, z in zip(data["frames"], position, rotation, pixels, depth, strict=True):
        q = quaternion(basis)
        if previous is not None and q @ previous < 0:
            q = -q
        frame.update(position=xyz.tolist(), quaternion=q.tolist())
        frame["subject"].update(anchor=uv.tolist(), depth_m=float(z))
        previous = q
    angular_step = (np.einsum("nij,nij->n", rotation[1:], rotation[:-1])-1)*.5
    step_degrees = np.degrees(np.arccos(np.clip(angular_step,-1.,1.)))
    data["diagnostics"]["rotation_high_frequency_deg2"] = (
        float(np.mean(np.diff(step_degrees)**2)) if len(position)>2 else None
    )
    return position, rotation, sensor


def refine_body_parts(data, position, rotation, samples):
    if len(samples) < 6:
        return position, rotation, 0
    values = np.asarray(samples)
    indices = values[:, 0].astype(int)
    direction = values[:, 1:4]
    direction = direction/np.maximum(.03, np.linalg.norm(direction, axis=1, keepdims=True))
    front = np.einsum("nij,nj->ni", rotation[indices], direction*CV_AXES)
    yaw = -np.arctan2(front[:, 0], -front[:, 1])
    seen = np.asarray([f["subject"]["observed"] for f in data["frames"]])[indices]
    confidence = seen*sigmoid(values[:, 8])*np.clip((sigmoid(values[:, 7])-.25)/.66, 0., 1.)
    yaw_weight = confidence*np.clip((.75-abs(yaw))/.35, 0., 1.)
    fps = data["fps"]
    changes, support = local_average(indices, yaw[:, None], yaw_weight, len(position), .135*fps)
    angle = .40*changes.ravel()/np.maximum(.7, support)
    attitude = yaw_matrices(angle)@rotation
    center = np.einsum("nij,nj->ni", yaw_matrices(.65*angle), position)

    # Reconcile depth and pelvis image position in camera coordinates, where
    # the range measurements are independent of the heading adjustment.
    size = data["subject_height_m"]/REFERENCE_HEIGHT
    ray = np.c_[values[:, 9:11]+values[:, 4:6]/4, np.ones(len(values))]
    depth = 4*np.exp(values[:, 11]+values[:, 6])*size
    measured = ray*depth[:, None]*CV_AXES
    estimated = -np.einsum("ni,nij->nj", position[indices], rotation[indices])
    residual = measured-estimated
    range_weight = confidence*np.clip((.58*size-abs(residual[:, 2]))/(.35*size), 0., 1.)
    delta, support = local_average(indices, residual, range_weight, len(position), .145*fps)
    delta = .46*delta/np.maximum(1., support[:, None])
    center -= np.einsum("nij,nj->ni", attitude, delta)
    count = int(np.count_nonzero((abs(angle)>.013) | (np.linalg.norm(delta, axis=1)>.006*size)))
    return center, attitude, count


def reconcile_moving_pose(data, position, rotation, parts, heading):
    """Keep the pelvis ray, position and heading consistent during co-motion."""
    if len(parts)<6 or len(heading)<6 or len(position)<6:
        return position, rotation, 0
    motion = motion_support(data, rotation)
    if motion<=0:
        return position, rotation, 0
    frames = data["frames"]
    fps = data["fps"]
    edge = max(2, round(.16*fps)-1)
    visible = np.asarray([frame["subject"]["observed"] for frame in frames])
    view = view_support(data, position, rotation)
    refined_position = position
    refined_rotation = rotation
    if view>0:
        turn = yaw_matrices(view*corroborated_turn(rotation, heading, visible, fps))
        refined_position = (turn@position[:, :, None])[:, :, 0]
        refined_rotation = turn@rotation

    # Reconcile the full-frame and independently cropped pelvis measurements.
    # An angular inconsistency changes the transverse position at the same depth.
    k = data["intrinsics"]
    anchor = np.asarray([frame["subject"]["landmark_anchor"] for frame in frames])
    ray = (anchor*[k["width"], k["height"]]-[k["cx"], k["cy"]])/[k["fx"], k["fy"]]
    ray = smooth_with_velocity(ray, max(.5, .075*fps), edge)
    values = np.asarray(parts)
    index = values[:, 0].astype(int)
    measured = values[:, 9:11]+values[:, 4:6]/4
    quality = sigmoid(values[:, 7])*sigmoid(values[:, 8])*visible[index]
    correction, support = local_average(index, measured-ray[index], quality, len(position), max(.5, .14*fps))
    correction /= np.maximum(.40, support[:, None])
    agreement = np.clip((.060-np.linalg.norm(correction, axis=1))/.044, 0., 1.)
    ray += .5*correction
    sensor = -np.einsum("ni,nij->nj", refined_position, refined_rotation)
    depth = np.maximum(.25, -sensor[:, 2])
    delta = ray-sensor[:, :2]*[1., -1.]/depth[:, None]
    magnitude = np.linalg.norm(delta, axis=1)
    weight = .80*motion*visible*agreement*np.clip((magnitude-.012)/.018, 0., 1.)
    sensor[:, :2] += delta*depth[:, None]*weight[:, None]*[1., -1.]
    refined_position = -(refined_rotation@sensor[:, :, None])[:, :, 0]

    if view>0:
        yaw = np.unwrap(np.arctan2(refined_rotation[:, 1, 0], refined_rotation[:, 0, 0]))
        window = max(.5, .10*fps)
        curve = smooth_with_velocity(yaw[:, None], window, edge).ravel()
        refined_rotation = yaw_matrices(view*(curve-yaw))@refined_rotation
        path = smooth_with_velocity(refined_position, window, edge)
        refined_position += view*(path-refined_position)

    count = int(np.count_nonzero((np.linalg.norm(refined_position-position, axis=1)>.006) |
                                 (np.linalg.norm(refined_rotation-rotation, axis=(1, 2))>.018)))
    return refined_position, refined_rotation, count


class DetailHeading:
    def __init__(self):
        self.model = None
        self.metric_model = None
        self.face_model = None
        self.parts_model = None
        self.sequence_model = None
        self.heading = PartHeadingObservations()
        self.samples = []
        self.faces = []
        self.parts = []

    def observe(self, index, image, camera, prediction):
        if self.model is None:
            self.model, _ = load_network("calibrated-detail-heading.onnx")
            self.metric_model, _ = load_network("calibrated-detail-depth.onnx")
            self.face_model, _ = load_network("calibrated-face-heading.onnx")
            self.parts_model, _ = load_network("calibrated-body-parts.onnx")
        information = heading_context(prediction)
        pixels = detail_pixels(image, camera, information)
        blob = pixels[None].astype(np.float32)/255-.5
        self.model.setInput(blob, "details")
        self.model.setInput(information[None], "geometry")
        residual, confidence = self.model.forward().ravel()
        self.metric_model.setInput(blob, "details")
        self.metric_model.setInput(information[None], "geometry")
        _, metric_confidence, distance, du, dv = self.metric_model.forward().ravel()
        yaw = np.arctan2(information[7], information[8])+residual
        sample = (index, yaw, confidence, metric_confidence, distance+information[6],
                  du/5+information[2], dv/5+information[3])
        if np.isfinite(sample).all():
            self.samples.append(sample)
        face = observe_face(self.face_model, blob, information, index)
        if np.isfinite(face).all():
            self.faces.append(face)
        parts = observe_body_parts(self.parts_model, image, camera, pixels, information, prediction, index)
        if np.isfinite(parts).all():
            self.parts.append(parts)
        self.heading.observe(index, image, camera, prediction, information)

    def refine(self, data, position, rotation, quaternion, fixed=False):
        fixed = fixed or data["diagnostics"].get("stationary_camera_center", False)
        detail = None
        face_count = parts_count = sequence_count = 0
        if not fixed:
            detail = self.refine_detail(data, position, rotation)
            if detail is not None:
                position, rotation, detail_count = detail
                data["diagnostics"]["detail_heading_frames"] = detail_count
            position, rotation, face_count = refine_face(data, position, rotation, self.faces)
            position, rotation, parts_count = refine_body_parts(data, position, rotation, self.parts)
            position, rotation, sequence_count, self.sequence_model = refine_sequence_heading(
                data, position, rotation, self.faces, self.parts, self.sequence_model)
        position, rotation, part_heading_count = refine_part_heading(
            data, position, rotation, self.heading.samples, fixed=fixed, calibrated=True)
        reconciled = 0
        if not fixed:
            position, rotation, reconciled = reconcile_moving_pose(data, position, rotation, self.parts,
                                                                   self.heading.samples)
        if detail is None and not (face_count or parts_count or sequence_count or part_heading_count or reconciled):
            return None
        data["diagnostics"]["face_heading_frames"] = face_count
        data["diagnostics"]["body_parts_frames"] = parts_count
        if sequence_count:
            data["diagnostics"]["temporal_heading_frames"] = sequence_count
        if part_heading_count:
            data["diagnostics"]["part_heading_frames"] = part_heading_count
        if reconciled:
            data["diagnostics"]["motion_reconciled_frames"] = reconciled
        return write_pose(data, position, rotation, quaternion)

    def refine_detail(self, data, position, rotation):
        frames = data["frames"]
        if len(self.samples) < 5:
            return None
        pitch_variation = np.std(rotation[:, 2, 2])
        targets = np.asarray([f["subject"]["aim_target"] for f in frames])
        deformation = np.percentile(np.linalg.norm(targets-np.median(targets, axis=0), axis=1), 80)
        # A changing vertical view and a moving head relative to the pelvis
        # reduce the reliability of the local crops as a heading reference.
        weight = np.clip((.30-pitch_variation)/.12, 0., 1.)
        weight *= np.clip(1-max(0., pitch_variation-.11)*max(0., deformation-.10)/(.12*.08), 0., 1.)
        if weight == 0:
            return None
        samples = np.asarray(self.samples)
        idx, angle, confidence, metric_confidence = samples[:, :4].T
        idx = idx.astype(int)
        seen = np.asarray([f["subject"]["observed"] for f in frames])
        yaw = np.arctan2(rotation[:, 0, 2], -rotation[:, 1, 2])
        delta = angle-yaw[idx]
        delta = np.arctan2(np.sin(delta), np.cos(delta))
        support = sigmoid(confidence)*seen[idx]*np.clip(1-abs(delta)/.66, 0., 1.)
        if np.count_nonzero(support>.2)<5:
            return None
        sigma = max(1., .15*data["fps"])
        curve, den = local_average(idx, delta[:, None], support, len(frames), sigma)
        adjustment = weight*curve.ravel()/np.maximum(.5, den)
        rotation = yaw_matrices(adjustment) @ rotation
        position = np.einsum("nij,nj->ni", yaw_matrices(.65*adjustment), position)
        k = data["intrinsics"]
        dimensions = np.array([k["width"], k["height"]])
        focal, principal = np.array([k["fx"], k["fy"]]), np.array([k["cx"], k["cy"]])
        sensor = -np.einsum("ni,nij->nj", position, rotation)
        depth = np.maximum(.25, -sensor[:, 2])
        anchor = np.asarray([f["subject"]["landmark_anchor"] for f in frames])
        bearing = (anchor*dimensions-principal)/focal
        metric, den = local_average(idx, samples[:, 4:], sigmoid(metric_confidence)*seen[idx], len(frames), sigma)
        metric /= np.maximum(.001, den[:, None])
        metric_weight = np.clip(den/.6, 0., 1.)
        bearing += (metric[:, 1:]-bearing)*metric_weight[:, None]
        ray = np.c_[bearing*[1., -1.], -np.ones(len(frames))]
        projected = -np.einsum("nij,nj->ni", rotation, ray)*depth[:, None]
        position += .75*gaussian((projected-position)*seen[:, None], max(1., .10*data["fps"]))
        metric_radius = 4*np.exp(np.clip(metric[:, 0], -1.5, 1.0))*data["subject_height_m"]/REFERENCE_HEIGHT
        ratio = metric_radius/np.maximum(.25, np.linalg.norm(position, axis=1))
        position *= 1+.70*(metric_weight*np.clip(ratio-1, -.18, .18))[:, None]
        return position, rotation, int(np.count_nonzero(abs(adjustment)>.01))
