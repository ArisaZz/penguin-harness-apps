"""Independent, ground-anchored visual odometry for the optional world output."""

from dataclasses import dataclass
import math

import cv2
import numpy as np


BLENDER_TO_CV = np.diag([1., -1., -1.])
LEVEL = np.array([[1., 0., 0.], [0., 0., 1.], [0., -1., 0.]])
KEY_STRIDE = 5


def unit(v):
    return v / max(1e-12, np.linalg.norm(v))


def rays(points, k):
    return np.c_[(points - k[:2, 2]) / k.diagonal()[:2], np.ones(len(points))]


def project(points, k):
    return points[:, :2] / np.maximum(points[:, 2:], 1e-9) * k.diagonal()[:2] + k[:2, 2]


def rigid_rotation(source, target):
    u, _, vt = np.linalg.svd(target.T @ source)
    u[:, -1] *= np.linalg.det(u @ vt)
    return u @ vt


def rotation_only(a, b, k):
    source, target = rays(a, k), rays(b, k)
    source /= np.linalg.norm(source, axis=1, keepdims=True)
    target /= np.linalg.norm(target, axis=1, keepdims=True)
    r = rigid_rotation(source, target)
    for _ in range(2):
        residual = np.linalg.norm(project(source @ r.T, k) - b, axis=1)
        keep = residual <= np.quantile(residual, .75)
        r = rigid_rotation(source[keep], target[keep])
    residual = np.linalg.norm(project(source @ r.T, k) - b, axis=1)
    return r, residual


def ground_homography(a, b, k, size, content):
    width, height = size
    top, bottom = content
    cutoff = top + .54 * (bottom - top)
    lower = (a[:, 1] > cutoff) & (b[:, 1] > cutoff)
    if lower.sum() < 16:
        return None
    a, b = a[lower], b[lower]
    homography, mask = cv2.findHomography(a, b, cv2.RANSAC, .85, maxIters=90, confidence=.995)
    if homography is None:
        return None
    good = mask.ravel() > 0
    a, b = a[good], b[good]
    if (len(a) < max(13, .55 * lower.sum()) or np.ptp(a[:, 0]) < .30 * width
            or np.ptp(a[:, 1]) < .13 * (bottom - top)):
        return None
    residual = np.linalg.norm(cv2.perspectiveTransform(a[:, None], homography)[:, 0] - b, axis=1)
    g = np.linalg.solve(k, homography @ k)
    if np.linalg.det(g) <= 0 or not np.isfinite(g).all():
        return None
    g /= np.cbrt(np.linalg.det(g))
    if np.linalg.norm(g - np.eye(3)) > .68:
        return None
    _, rotations, _, normals = cv2.decomposeHomographyMat(homography, k)
    return g, a, b, residual, [(r, n.ravel()) for r, n in zip(rotations, normals)]


def plane_motion(g, down):
    u = unit(np.cross(down, [0., 0., 1.]))
    v = np.cross(down, u)
    gu, gv = g @ u, g @ v
    scale = (np.linalg.norm(gu) + np.linalg.norm(gv)) * .5
    if scale < .2:
        return None
    x = unit(gu)
    y = unit(gv - x * (x @ gv))
    rotation = np.column_stack((x, y, np.cross(x, y))) @ np.stack((u, v, down))
    if np.trace(rotation) < 2.93:
        return None
    return rotation, g @ down / scale - rotation @ down


def camera_matrices(quaternions):
    w, x, y, z = np.asarray(quaternions).T
    return np.stack([1 - 2*(y*y + z*z), 2*(x*y - z*w), 2*(x*z + y*w),
                     2*(x*y + z*w), 1 - 2*(x*x + z*z), 2*(y*z - x*w),
                     2*(x*z - y*w), 2*(y*z + x*w), 1 - 2*(x*x + y*y)], axis=1).reshape(-1, 3, 3)


def high_frequency(positions, rotations, fps):
    if len(positions) < 5:
        return None
    # Same half-second box filter in both systems, on linear and angular velocities.
    span = min(len(positions)//2, max(3, round(fps*.5))) | 1
    pad = span//2
    window = np.full(span, 1/span)
    angular = np.array([
        cv2.Rodrigues(b @ a.T)[0].ravel() for a, b in zip(rotations, rotations[1:])
    ]) * (fps * 180/np.pi)

    def energy(values):
        local = np.column_stack([
            np.convolve(np.pad(v, pad, mode="edge"), window, mode="valid") for v in values.T
        ])
        return float(np.mean(np.sum((values - local)**2, axis=1)))

    return {"translation_m2_s2": energy(np.diff(positions, axis=0)*fps),
            "rotation_deg2_s2": energy(angular)}


def jumps(positions, rotations, fps):
    if len(positions) < 4:
        return []
    dt = np.linalg.norm(np.diff(positions, axis=0), axis=1)
    da = np.degrees(np.arccos(np.clip(
        (np.einsum("nij,nij->n", rotations[:-1], rotations[1:])-1)*.5, -1., 1.)))
    result = []
    for values, minimum, kind in ((dt, 4/fps, "translation"), (da, 150/fps, "rotation")):
        median = np.median(values)
        mad = np.median(np.abs(values-median))
        frames = np.flatnonzero(values > max(minimum, median + 7*1.4826*mad))
        result.extend({"frame": int(index+1), "kind": kind, "step": float(values[index])}
                      for index in frames)
    return sorted(result, key=lambda item: item["frame"])


@dataclass
class Key:
    frame: int
    gray: np.ndarray
    mask: np.ndarray
    points: np.ndarray


class WorldTrack:
    def __init__(self, follow):
        self.follow = follow
        self.anchor = None
        self.last = None
        self.edges = []
        self.mask_fractions = []
        self.weak_texture = []
        self.mask_rejected = 0
        self.tracks_before_mask = 0
        self.cut = False

    def push(self, frame, gray, mask, points, k, shot):
        if self.anchor is None:
            self.k = k
            self.size = (gray.shape[1], gray.shape[0])
            rows = np.flatnonzero(np.std(gray, axis=1) > 5)
            self.content = (int(rows[0]), int(rows[-1])) if len(rows) else (0, gray.shape[0]-1)
            self.valid_mask = np.full_like(mask, 255)
            self.anchor = self.key(frame, gray, mask, points)
        elif frame-self.anchor.frame >= KEY_STRIDE:
            self.add_edge(Key(frame, gray, mask, points))
            self.anchor = self.key(frame, gray, mask, points)
        self.last = Key(frame, gray, mask, points)
        self.cut = shot > 0
        self.mask_fractions.append(1-cv2.countNonZero(mask)/mask.size)
        if frame % KEY_STRIDE == 0:
            top, bottom = self.content
            thumbnail = cv2.resize(gray[top:bottom+1], (32, 18), interpolation=cv2.INTER_AREA)
            detail = np.abs(cv2.Laplacian(thumbnail, cv2.CV_32F))
            self.weak_texture.append(float(np.mean(detail < 5)))

    def key(self, frame, gray, mask, points):
        # Reserve floor features so bright midground corners cannot crowd them out.
        top, bottom = self.content
        start = round(top+.54*(bottom-top))
        floor_mask = mask[start:bottom-3].copy()
        if floor_mask.shape[0] >= 6:
            existing = points[points[:, 1] >= start]
            for x, y in np.rint(existing).astype(int):
                cv2.circle(floor_mask, (x, y-start), 5, 0, -1)
            found = cv2.goodFeaturesToTrack(
                gray[start:bottom-3], 72, .004, 6, mask=floor_mask, blockSize=5
            )
            if found is not None:
                found = found.reshape(-1, 2)
                found[:, 1] += start
                points = np.vstack((points, found))
        return Key(frame, gray, mask, points)

    def add_edge(self, current):
        before = self.anchor
        src = before.points
        ids, b = self.follow(before.gray, current.gray, src, self.valid_mask)
        a = src[ids]
        px = np.rint(b).astype(int)
        keep = current.mask[px[:, 1], px[:, 0]] > 0
        self.tracks_before_mask += len(a)
        self.mask_rejected += int((~keep).sum())
        a, b = a[keep], b[keep]
        # Letterbox edges and the extreme corners can dominate low-texture material.
        top, bottom = self.content
        lo, hi = top+4, bottom-4
        inside = (a[:, 1] > lo) & (a[:, 1] < hi) & (b[:, 1] > lo) & (b[:, 1] < hi)
        a, b = a[inside], b[inside]
        self.edges.append((current.frame, a, b))
        self.anchor = current

    def fit(self, data, quaternion):
        if self.last.frame != self.anchor.frame:
            self.add_edge(self.last)
        n = len(data["frames"])
        q_relative = [f["quaternion"] for f in data["frames"]]
        r_relative = camera_matrices(q_relative)
        root = np.asarray([f["position"] for f in data["frames"]])
        pelvis_in_camera = -np.einsum("nji,nj->ni", r_relative, root)
        fps = data["fps"]
        size, k = self.size, self.k
        top, bottom = self.content
        evidence, reprojection, support, rotation_residuals = [], [], [], []
        planar_intervals = 0
        counts = np.zeros(3, int)
        azimuth = []
        for end, a, b in self.edges:
            if len(a) < 16:
                support.append(0)
                evidence.append((end, np.eye(3), None))
                continue
            rotation, residual = rotation_only(a, b, k)
            horizontal = np.ptp(a[:, 0])
            vertical = np.ptp(a[:, 1])
            broad = horizontal > .36*size[0] and vertical > .24*(bottom-top)
            if broad:
                rotation_residuals.append(float(np.quantile(residual, .8)))
                azimuth.append(float(np.median(b[:, 0]-a[:, 0])))
            floor = ground_homography(a, b, k, size, self.content)
            if floor is not None and broad:
                planar_intervals += 1
            else:
                floor = None
            is_rotation = broad and np.quantile(residual, .8) <= .70
            use = residual <= 1.
            valid = a[use]
            errors = residual[use]
            if floor is not None:
                floor_a, floor_errors = floor[1], floor[3]
                above_floor = valid[:, 1] <= top + .54*(bottom-top)
                valid = np.concatenate((valid[above_floor], floor_a))
                errors = np.concatenate((errors[above_floor], floor_errors))
            if not broad:
                valid, errors = valid[:0], errors[:0]
            bands = np.clip(((valid[:, 1]-top) / max(1, bottom-top)*3).astype(int), 0, 2)
            counts += np.bincount(bands, minlength=3)
            support.append(len(valid))
            reprojection.extend(errors)
            evidence.append((end, rotation if broad else np.eye(3), (floor, is_rotation, broad)))
        total = len(evidence)
        rotation_coverage = len(rotation_residuals)/total
        static_fraction = sum(bool(state and state[1]) for _, _, state in evidence)/total
        ground_coverage = planar_intervals/total
        initial = self.initial_attitude(evidence)
        translations, attitudes, trusted, measured = self.chain(evidence, initial)
        missing = np.flatnonzero(np.diff(np.r_[False, ~trusted, False].astype(int)))
        gaps = [list(map(int, (lo, hi-1))) for lo, hi in zip(missing[::2], missing[1::2])]
        long_gap = any(hi-lo+1 > .65*fps for lo, hi in gaps)
        edge_gap = not trusted[-1] and bool(gaps) and gaps[-1][1]-gaps[-1][0]+1 > KEY_STRIDE
        scale, scale_data = self.scale(data, translations, attitudes, pelvis_in_camera, trusted)
        metric = (not self.cut and not long_gap and not edge_gap and ground_coverage >= .65
                  and trusted.mean() >= .88 and scale is not None)
        fixed = not self.cut and static_fraction >= .94 and rotation_coverage >= .95
        keys = np.r_[0, [end for end, _, _ in evidence]]
        if keys[-1]-keys[-2] < KEY_STRIDE:
            keys = keys[:-1]
        key_fps = fps / KEY_STRIDE
        root_high = high_frequency(root[keys], r_relative[keys], key_fps)
        diagnostics = {
            "confidence": "general" if metric or fixed else "low",
            "camera_state": "translation_unresolved",
            "foreground_mask_fraction": float(np.mean(self.mask_fractions)),
            "foreground_endpoint_rejected_fraction": self.mask_rejected/max(1, self.tracks_before_mask),
            "static_feature_count_p50": float(np.median(support)) if support else 0.,
            "feature_band_counts": dict(zip(("upper", "middle", "lower"), counts.tolist())),
            "weak_texture_fraction": float(np.mean(self.weak_texture)),
            "background_reprojection_px": {
                f"p{p}": float(np.percentile(reprojection, p)) if len(reprojection) else None for p in (50, 90)
            },
            "rotation_only_residual_px_p80": float(np.median(rotation_residuals)) if rotation_residuals else None,
            "horizontal_feature_flow_px_p50": float(np.median(azimuth)) if azimuth else None,
            "broad_background_coverage": rotation_coverage,
            "rotation_only_fraction": static_fraction,
            "ground_coverage": ground_coverage,
            "metric_coverage": float(trusted.mean()),
            "unobserved_intervals": gaps,
            "key_stride_frames": KEY_STRIDE,
            "translation_per_camera_height_p50": float(np.median(measured)) if measured else None,
            "scale_fit": scale_data,
            "root_excursion_m": float(np.linalg.norm(root-root[0], axis=1).max()),
            "root_high_frequency": high_frequency(root, r_relative, fps),
            "root_jumps": jumps(root, r_relative, fps),
            "world_jumps": None,
            "world_subject_jumps": None,
            "world_high_frequency": None,
            "same_cadence_high_frequency": {"world": None, "root": root_high},
            "world_excursion_m": None,
            "world_to_root_excursion_ratio": None,
            "trend_speed_mps": None,
            "drift_speed_mps": None,
            "warnings": [],
        }
        warnings = diagnostics["warnings"]
        if self.cut:
            warnings.append("shot_cut")
        if rotation_coverage < .8 or ground_coverage < .65 and not fixed:
            warnings.append("weak_background")
        if (long_gap or edge_gap) and not fixed:
            warnings.append("background_gaps")
        if not metric and not fixed:
            warnings.append("metric_unobservable")
        if metric and gaps:
            warnings.append("interpolated_motion")
        if data.get("intrinsics", {}).get("estimated"):
            warnings.append("estimated_intrinsics")
        anchor = next((f["frame"] for f in data["frames"]
                       if f["subject"]["observed"] and f["subject"].get("confidence", 1.) >= .30), None)
        camera = subject = quaternions = None
        if (metric or fixed) and anchor is not None:
            cv_attitudes = attitudes
            attitudes = attitudes @ BLENDER_TO_CV
            pelvis_world = np.einsum("nij,nj->ni", attitudes, pelvis_in_camera)
            forward = (attitudes[anchor] @ r_relative[anchor].T) @ [0., -1., 0.]
            yaw = -np.pi/2 - math.atan2(forward[1], forward[0])
            yaw_rotation = cv2.Rodrigues(np.array([0., 0., yaw]))[0]
            up_to_scale = translations * (scale if scale is not None else 1.)
            drift = float(np.linalg.norm(up_to_scale[-1]-up_to_scale[0]) / ((n-1)/fps))
            if fixed:
                diagnostics["camera_state"] = "stationary_or_pan"
                diagnostics["drift_speed_mps"] = drift if metric else None
                if metric and (drift > .05 or np.linalg.norm(up_to_scale-up_to_scale[0], axis=1).max() > .20):
                    warnings.append("stationary_background_drift")
                    diagnostics["confidence"] = "low"
                up_to_scale = np.zeros_like(translations)
            else:
                diagnostics["camera_state"] = "translation_supported"
            if metric and not fixed:
                # Reconstruct unresolved short spans between measured key poses.
                key_frames = np.r_[0, [end for end, _, _ in evidence]]
                good_keys = key_frames[trusted[key_frames]]
                up_to_scale = np.column_stack([
                    np.interp(np.arange(n), good_keys, axis[good_keys]) for axis in up_to_scale.T
                ])
            raw_subject = up_to_scale + pelvis_world
            camera = (up_to_scale-raw_subject[anchor]) @ yaw_rotation.T
            subject = (raw_subject-raw_subject[anchor]) @ yaw_rotation.T
            world_r = yaw_rotation @ attitudes
            quaternions = []
            for attitude in world_r:
                q = quaternion(attitude)
                if quaternions and q @ quaternions[-1] < 0:
                    q = -q
                quaternions.append(q.tolist())
            movement = np.linalg.norm(camera-camera[0], axis=1)
            diagnostics["world_excursion_m"] = float(movement.max())
            diagnostics["world_to_root_excursion_ratio"] = float(movement.max()/max(.001, diagnostics["root_excursion_m"]))
            time = np.arange(n)/fps
            direction = (time-time.mean()) @ camera / np.sum((time-time.mean())**2)
            diagnostics["trend_speed_mps"] = float(np.linalg.norm(direction))
            axis = cv_attitudes[0, :, 2] @ yaw_rotation.T
            along = (camera-camera[0]) @ axis
            diagnostics["initial_view_axis_travel_m"] = float(along[-1])
            lateral = (camera-camera[0]) @ (world_r[0] @ [1., 0., 0.])
            range_to_subject = np.linalg.norm(subject-camera, axis=1)
            diagnostics["subject_range_change_m"] = float(range_to_subject[-1]-range_to_subject[0])
            diagnostics["initial_right_travel_m"] = float(lateral[-1])
            diagnostics["lateral_excursion_m"] = float(np.ptp(lateral))
            travel = np.linalg.norm(np.diff(camera, axis=0), axis=1).sum()
            subject_travel = float(np.linalg.norm(np.diff(subject, axis=0), axis=1).sum())
            diagnostics["integrated_camera_travel_m"] = float(travel)
            diagnostics["integrated_subject_travel_m"] = subject_travel
            diagnostics["camera_net_displacement_m"] = float(movement[-1])
            diagnostics["subject_net_displacement_m"] = float(np.linalg.norm(subject[-1]-subject[0]))
            diagnostics["camera_to_subject_travel_ratio"] = float(travel/subject_travel) if subject_travel > 1e-6 else None
            diagnostics["net_over_path_length_ratio"] = float(movement[-1]/travel) if travel > .001 else None
            forward_directions = -world_r[:, :, 2]
            yaw_angles = np.unwrap(np.arctan2(forward_directions[:, 1], forward_directions[:, 0]))
            diagnostics["net_yaw_deg"] = float(np.degrees(yaw_angles[-1]-yaw_angles[0]))
            significant = np.diff(along)[np.abs(np.diff(along)) > .002]
            diagnostics["view_axis_forward_fraction"] = float(np.mean(significant > 0)) if len(significant) else None
            diagnostics["world_jumps"] = jumps(camera, world_r, fps)
            diagnostics["world_subject_jumps"] = jumps(subject, world_r, fps)
            diagnostics["world_subject_jumps"] = [
                item for item in diagnostics["world_subject_jumps"] if item["kind"] == "translation"
            ]
            diagnostics["world_high_frequency"] = high_frequency(camera, world_r, fps)
            high = high_frequency(camera[keys], world_r[keys], key_fps)
            diagnostics["same_cadence_high_frequency"]["world"] = high
            if high and root_high and any(high[var] > .65*root_high[var] and high[var] > level
                                      for var, level in (("translation_m2_s2", .005), ("rotation_deg2_s2", 9.))):
                warnings.append("world_high_frequency")
            if (metric and not fixed and ground_coverage >= .9 and scale_data["relative_mad"] < .12
                    and not warnings and static_fraction < .3):
                diagnostics["confidence"] = "trusted"
        else:
            diagnostics["confidence"] = "low"
            if anchor is None:
                warnings.append("subject_anchor_missing")
        observable = camera is not None and diagnostics["confidence"] != "low"
        reasons = []
        if not observable:
            if camera is not None:
                diagnostics["camera_state"] = "translation_unresolved"
                for key in (
                    "world_jumps", "world_subject_jumps", "world_high_frequency",
                    "world_excursion_m", "world_to_root_excursion_ratio", "trend_speed_mps",
                    "integrated_camera_travel_m", "integrated_subject_travel_m",
                    "camera_net_displacement_m", "subject_net_displacement_m",
                    "camera_to_subject_travel_ratio", "initial_view_axis_travel_m",
                    "initial_right_travel_m", "lateral_excursion_m", "subject_range_change_m",
                    "net_over_path_length_ratio", "net_yaw_deg", "view_axis_forward_fraction",
                ):
                    diagnostics[key] = None
                diagnostics["same_cadence_high_frequency"]["world"] = None
            if self.cut:
                reasons.append("shot_cut")
            if diagnostics["static_feature_count_p50"] < 16 or rotation_coverage < .8:
                reasons.append("insufficient_static_features")
            if ground_coverage < .65 and not fixed:
                reasons.append("ground_support_insufficient")
            if long_gap or edge_gap:
                reasons.append("background_gaps")
            if scale is None and not fixed:
                reasons.append("scale_unresolved")
            if anchor is None:
                reasons.append("subject_anchor_missing")
            if "stationary_background_drift" in warnings:
                reasons.append("stationary_background_drift")
            if not reasons:
                reasons.append("metric_unobservable")
        world = {
            "status": "observable" if observable else "unobservable",
            "reason_codes": reasons,
            "purpose": "background_referenced_camera_and_subject_motion",
            "coordinate_system": "blender_z_up_camera_to_world_quaternion_wxyz",
            "unit": "m",
            "frame0_anchor": {"frame": anchor, "origin": "subject_pelvis",
                              "horizontal_facing": "-Y", "up": "ground_normal_with_level_prior"},
            "camera_positions": camera.tolist() if observable else None,
            "camera_quaternions": quaternions if observable else None,
            "subject_positions": subject.tolist() if observable else None,
            "scale_s": float(scale) if metric and observable else None,
            "diagnostics": diagnostics,
        }
        data["primary_output"] = "world"
        data["world"] = world
        data["subject_relative"] = {
            "poses": "frames",
            "coordinate_system": data.get("coordinate_system", "blender_z_up_camera_to_subject_root_quaternion_wxyz"),
            "unit": "m",
            "purpose": "task_evaluation_and_retargeting",
            "anchor": {"origin": "subject_pelvis_each_frame", "horizontal_facing": "-Y", "up": "+Z"},
        }

    @staticmethod
    def initial_attitude(evidence):
        # Transport homography normals to the beginning using rotation-only fits.
        priors = []
        prefix = np.eye(3)
        nominal = -LEVEL[2]
        for _, r, state in evidence[:12]:
            if state and state[0] is not None:
                candidates = [
                    prefix @ n for attitude, n in state[0][4]
                    if np.linalg.norm(n) > .98 and (prefix @ n) @ nominal > .86
                    and np.trace(r.T @ attitude) > 2.996
                ]
                if candidates:
                    priors.append(max(candidates, key=lambda normal: normal @ nominal))
            prefix = prefix @ r.T
        down = unit(np.median(priors, axis=0)) if len(priors) >= 3 else nominal
        right = unit(np.cross(down, [0., 0., 1.]))
        up = -down
        return np.stack((right, np.cross(up, right), up))

    def chain(self, evidence, initial):
        centers, attitudes = [np.zeros(3)], [initial]
        intervals = [0]
        quality = [True]
        measured = []
        for end, rotation, state in evidence:
            attitude = attitudes[-1]
            center = centers[-1]
            plane, near_zero, _ = state or (None, False, False)
            solution = plane_motion(plane[0], -attitude[2]) if plane is not None else None
            if solution is not None:
                planar_rotation, offset = solution
                height = 1 + center[2]
                step = -attitude @ planar_rotation.T @ offset * height
                if np.linalg.norm(step) <= .32*height and height+step[2] > .25:
                    measured.append(float(np.linalg.norm(offset)))
                    center = center + step
                    if not near_zero:
                        rotation = planar_rotation
                else:
                    solution = None
            if near_zero and solution is None:
                measured.append(0.)
            quality.append(near_zero or solution is not None)
            centers.append(center)
            attitudes.append(attitude @ rotation.T)
            intervals.append(end)
        frames = np.arange(intervals[-1]+1)
        world = np.column_stack([np.interp(frames, intervals, axis) for axis in np.asarray(centers).T])
        rotations = [initial]
        trusted = np.ones(len(frames), bool)
        for i, (start, end) in enumerate(zip(intervals, intervals[1:])):
            a, b = attitudes[i:i+2]
            rv = cv2.Rodrigues(a.T @ b)[0]
            rotations.extend(a @ cv2.Rodrigues(rv*(step/(end-start)))[0] for step in range(1, end-start+1))
            trusted[start+1:end+1] = quality[i+1]
        return world, np.asarray(rotations), trusted, measured

    def scale(self, data, translations, attitudes, pelvis_in_camera, trusted):
        # A standing pelvis intersects the ground-parallel plane at 53% of height.
        # Fit camera heights in the same ground coordinate, never divide by ego travel.
        height = np.einsum("nij,nj->ni", attitudes @ BLENDER_TO_CV, pelvis_in_camera)[:, 2]
        up_to_scale = 1+translations[:, 2]
        ratios = (.53*data["subject_height_m"]-height) / np.maximum(.001, up_to_scale)
        subject = [f["subject"] for f in data["frames"]]
        top, bottom = np.asarray(self.content)/self.size[1]
        valid = np.asarray([
            s["observed"] and s["method"] != "weak-flow" and s["box"][1] >= top-.01
            and s["box"][1]+s["box"][3] <= bottom+.015 and s["box"][3] >= .16*(bottom-top)
            and s["box"][2] <= .67*s["box"][3] and s.get("confidence", 1.) >= .30
            for s in subject
        ])
        values = ratios[valid & trusted & (ratios > .4) & (ratios < 3.8)]
        details = {"candidates": len(values), "inliers": 0, "relative_mad": None}
        if not len(values):
            return None, details
        median = np.median(values)
        mad = np.median(np.abs(values-median))
        values = values[np.abs(values-median) <= max(.12, 2.8*1.4826*mad)]
        details.update(inliers=len(values), relative_mad=float(mad/median))
        if len(values) < max(6, .12*len(subject)) or mad/median > .26:
            return None, details
        return float(np.median(values)), details
