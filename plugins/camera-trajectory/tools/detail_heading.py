"""Refine calibrated proxy heading with local image evidence."""

import cv2
import numpy as np

from calibrated_joints import yaw_matrices
from pose_crop import JOINTS, REFERENCE_HEIGHT
from subject_pose import load_network, sigmoid
from temporal import gaussian

DETAIL_SIZE = 48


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
    focal, principal = k.diagonal()[:2], k[:2, 2]
    for center, extent in ((information[:2], .41), (information[2:4], .78)):
        scale = DETAIL_SIZE*radius/extent
        offset = DETAIL_SIZE*.5-scale*(center+principal/focal)
        affine = np.c_[np.diag(scale/focal), offset]
        crops.append(cv2.warpAffine(image, affine, (DETAIL_SIZE, DETAIL_SIZE), flags=cv2.INTER_LINEAR,
                                    borderMode=cv2.BORDER_REPLICATE))
    return np.concatenate(crops, axis=2).transpose(2, 0, 1)


def local_average(index, values, weights, count, sigma):
    radius = min(count-1, max(1, round(3*sigma)))
    kernel = np.exp(-.5*(np.arange(-radius, radius+1)/sigma)**2)
    sparse = np.zeros((values.shape[1]+1, count))
    sparse[:-1, index] = (values*weights[:, None]).T
    sparse[-1, index] = weights
    filtered = np.array([np.convolve(row, kernel, mode="full")[radius:radius+count] for row in sparse])
    return filtered[:-1].T, filtered[-1]


class DetailHeading:
    def __init__(self):
        self.model = None
        self.metric_model = None
        self.samples = []

    def observe(self, index, image, camera, prediction):
        if self.model is None:
            self.model, _ = load_network("calibrated-detail-heading.onnx")
            self.metric_model, _ = load_network("calibrated-detail-depth.onnx")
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

    def refine(self, data, position, rotation, quaternion):
        frames = data["frames"]
        if len(self.samples) < 5 or data["diagnostics"].get("stationary_camera_center"):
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
        sensor = -np.einsum("ni,nij->nj", position, rotation)
        depth = np.maximum(.25, -sensor[:, 2])
        pixels = (sensor[:, :2]*[1., -1.]/depth[:, None]*focal+principal)/dimensions
        previous = None
        for frame, xyz, basis, uv, z in zip(frames, position, rotation, pixels, depth, strict=True):
            q = quaternion(basis)
            if previous is not None and q @ previous < 0:
                q = -q
            frame.update(position=xyz.tolist(), quaternion=q.tolist())
            frame["subject"].update(anchor=uv.tolist(), depth_m=float(z))
            previous = q
        data["diagnostics"]["detail_heading_frames"] = int(np.count_nonzero(abs(adjustment)>.01))
        angular_step = (np.einsum("nij,nij->n", rotation[1:], rotation[:-1])-1)*.5
        step_degrees = np.degrees(np.arccos(np.clip(angular_step,-1.,1.)))
        data["diagnostics"]["rotation_high_frequency_deg2"] = (
            float(np.mean(np.diff(step_degrees)**2)) if len(frames)>2 else None
        )
        return position, rotation, sensor
