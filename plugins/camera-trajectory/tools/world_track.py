"""Independent, ground-anchored visual odometry for the optional world output."""

from dataclasses import dataclass
import math

import cv2
import numpy as np

from actor_world_fusion import separate_actor
from calibrated_constraints import fixed_center
from detail_heading import write_pose
from part_heading import refine_part_heading
from world_motion import Motion, choose_motion, continuing_pose, cost, overlap, relative_translation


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
        self.movie_heading = None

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
            # Carry precise endpoints for multi-view scale instead of re-detecting every track.
            survivors = self.edges[-1][2][:130]
            fresh, _ = overlap(points, survivors, 2.7)
            keep = np.ones(len(points), bool)
            keep[fresh] = False
            self.anchor = self.key(frame, gray, mask, np.vstack((survivors, points[keep][:100])))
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

    def fit(self, data, quaternion, detail_heading=None):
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
            broad = (len(a) >= 16 and np.ptp(a[:, 0]) > .27*size[0]
                     and np.ptp(a[:, 1]) > .19*(bottom-top))
            if not broad:
                support.append(0)
                evidence.append((end, np.eye(3), None, None))
                continue
            rotation, residual = rotation_only(a, b, k)
            rotation_residuals.append(float(np.quantile(residual, .8)))
            azimuth.append(float(np.median(b[:, 0]-a[:, 0])))
            floor = ground_homography(a, b, k, size, self.content)
            motion = choose_motion(a, b, k, rotation, residual, size, bottom-top)
            if floor is not None:
                planar_intervals += 1
                # Compare all three models on the same verified ground features as well.
                g, floor_a, floor_b, errors, _ = floor
                after_rotation = project(rays(floor_a,k) @ rotation.T,k)
                if (motion is None or motion.kind != "translation") and (
                    cost(errors, 8) < min(cost(np.linalg.norm(after_rotation-floor_b,axis=1), 3),
                                          cost(np.linalg.norm(floor_a-floor_b,axis=1), 0))
                ):
                    lower = a[:, 1] > top + .54*(bottom-top)
                    use = lower & (np.linalg.norm(cv2.perspectiveTransform(
                        a[:, None], k @ g @ np.linalg.inv(k))[:, 0]-b,axis=1) < 1.15)
                    motion = Motion("translation", rotation, residual, use, source="ground_homography")
            if motion is not None:
                valid, errors = a[motion.inliers], motion.residual[motion.inliers]
                if motion.source == "ground_homography":
                    valid, errors = floor[1], floor[3]
                bands = np.clip(((valid[:, 1]-top) / max(1, bottom-top)*3).astype(int), 0, 2)
                counts += np.bincount(bands, minlength=3)
                support.append(len(valid))
                reprojection.extend(errors)
            else:
                support.append(0)
            evidence.append((end, rotation, floor, motion))
        total = len(evidence)
        rotation_coverage = len(rotation_residuals)/total
        kinds = [m.kind if m is not None else "unobservable" for _, _, _, m in evidence]
        model_counts = {name: kinds.count(name) for name in ("stationary","rotation","translation","unobservable")}
        static_fraction = model_counts["stationary"]/total
        ground_coverage = planar_intervals/total
        initial = self.initial_attitude(evidence)
        translations, attitudes, trusted, measured = self.chain(evidence, initial)
        scale, scale_data = self.scale(data, translations, attitudes, pelvis_in_camera, trusted)
        gaps = self.gaps(trusted)
        long_gap = any(hi-lo+1 > .65*fps for lo, hi in gaps)
        metric = (not self.cut and not long_gap and ground_coverage >= .65
                  and trusted.mean() >= .88 and scale is not None and model_counts["translation"] > 0)
        fixed = not self.cut and model_counts["translation"] == 0 and model_counts["unobservable"] <= .42*total
        info = data.get("diagnostics", {})
        calibrated_proxy = info.get("variant")=="views-review" or info.get("movie_backend")=="proxy-geometry"
        near_fixed = (detail_heading is not None and metric and rotation_coverage>=.78
                      and np.max(np.linalg.norm(translations-translations[0],axis=1))*scale<.025)
        if (fixed or near_fixed) and calibrated_proxy and trusted.all():
            refined = fixed_center(data,root,r_relative,attitudes@BLENDER_TO_CV,quaternion)
            if refined is not None:
                root,r_relative,pelvis_in_camera = refined
                info["static_world_and_pelvis"] = True
        if detail_heading is not None and not self.cut:
            refined = detail_heading.refine(data,root,r_relative,quaternion,fixed=fixed or near_fixed)
            if refined is not None:
                root,r_relative,pelvis_in_camera = refined
        heading = detail_heading.heading if detail_heading is not None else self.movie_heading
        if self.movie_heading is not None and not self.cut:
            p, r, used = refine_part_heading(data, root, r_relative, self.movie_heading.samples,
                                             fixed=fixed or info.get("stationary_camera_center", False))
            if used:
                info["part_heading_frames"] = used
                root, r_relative, pelvis_in_camera = write_pose(data, p, r, quaternion)
        if metric and heading is not None and not near_fixed:
            p, r, used = separate_actor(data, root, r_relative, heading.samples, translations*scale,
                                        attitudes@BLENDER_TO_CV, trusted)
            if used:
                info["world_actor_refinement_frames"] = used
                root, r_relative, pelvis_in_camera = write_pose(data, p, r, quaternion)
        relative = False
        if not self.cut and not metric and not fixed:
            ground_relative = model_counts["translation"] > 0 and trusted.mean() >= .74 and bool(measured)
            if not ground_relative:
                translations, attitudes, trusted, measured = self.relative_chain(evidence, initial)
            relative = (len(measured) >= (2 if total >= 5 else 1)
                        and trusted.sum() >= min(n, max(4, round(.55*fps))))
        gaps = self.gaps(trusted)
        model = ("stationary" if not model_counts["rotation"] else "pure_rotation") if fixed else (
            "metric_translation" if metric else "relative_scale" if relative else "unobservable")
        keys = np.r_[0, [end for end, *_ in evidence]]
        if keys[-1]-keys[-2] < KEY_STRIDE:
            keys = keys[:-1]
        key_fps = fps / KEY_STRIDE
        root_high = high_frequency(root[keys], r_relative[keys], key_fps)
        diagnostics = {
            "confidence": "general" if metric or fixed or relative and trusted.mean() >= .85 else "low",
            "camera_state": model,
            "model_counts": model_counts,
            "model_intervals": [{"end_frame": end, "model": kind, "source": motion.source if motion else None}
                                for (end, _, _, motion), kind in zip(evidence,kinds)],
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
            "linked_translation_intervals": len(measured),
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
        if rotation_coverage < .8:
            warnings.append("weak_background")
        if model == "unobservable":
            warnings.append("metric_unobservable")
        if gaps:
            warnings.append("interpolated_motion" if metric else "background_gaps")
        if relative:
            warnings.append("relative_scale")
        if data.get("intrinsics", {}).get("estimated"):
            warnings.append("estimated_intrinsics")
        anchor = next((f["frame"] for f in data["frames"]
                       if f["subject"]["observed"] and f["subject"].get("confidence", 1.) >= .30), None)
        with_subject = anchor is not None and not relative
        camera = subject = quaternions = None
        if model != "unobservable":
            cv_attitudes = attitudes
            attitudes = attitudes @ BLENDER_TO_CV
            pelvis_world = np.einsum("nij,nj->ni", attitudes, pelvis_in_camera)
            yaw = 0.
            if with_subject:
                forward = (attitudes[anchor] @ r_relative[anchor].T) @ [0., -1., 0.]
                yaw = -np.pi/2 - math.atan2(forward[1], forward[0])
            yaw_rotation = cv2.Rodrigues(np.array([0., 0., yaw]))[0]
            path = translations * scale if metric else translations
            if fixed:
                path = np.zeros_like(path)
                if diagnostics["background_reprojection_px"]["p90"] is not None and (
                    diagnostics["background_reprojection_px"]["p90"] < .55 and trusted.mean() >= .92
                ):
                    diagnostics["confidence"] = "trusted"
            if metric and gaps:
                # Interpolate only isolated gaps across the connected ground solution.
                key_frames = np.r_[0, [end for end, *_ in evidence]]
                good_keys = key_frames[trusted[key_frames]]
                path = np.column_stack([
                    np.interp(np.arange(n), good_keys, axis[good_keys]) for axis in path.T
                ])
            first_valid = int(np.flatnonzero(trusted)[0]) if relative else 0
            origin = path[first_valid]
            if with_subject:
                raw_subject = path + pelvis_world
                origin = raw_subject[anchor]
                subject = (raw_subject-origin) @ yaw_rotation.T
            camera = (path-origin) @ yaw_rotation.T
            world_r = yaw_rotation @ attitudes
            quaternions = []
            for attitude in world_r:
                q = quaternion(attitude)
                if quaternions and q @ quaternions[-1] < 0:
                    q = -q
                quaternions.append(q.tolist())
            last_valid = int(np.flatnonzero(trusted)[-1]) if relative else len(camera)-1
            movement = np.linalg.norm(camera-camera[first_valid], axis=1)
            diagnostics["world_excursion_m"] = float(movement.max()) if not relative else None
            diagnostics["world_to_root_excursion_ratio"] = float(movement.max()/max(.001, diagnostics["root_excursion_m"])) if not relative else None
            time = np.arange(n)/fps
            direction = (time-time.mean()) @ camera / np.sum((time-time.mean())**2)
            diagnostics["trend_speed_mps"] = float(np.linalg.norm(direction)) if not relative else None
            axis = cv_attitudes[0, :, 2] @ yaw_rotation.T
            along = (camera-camera[0]) @ axis
            diagnostics["initial_view_axis_travel_m"] = float(along[-1]) if not relative else None
            lateral = (camera-camera[0]) @ (world_r[0] @ [1., 0., 0.])
            if subject is not None:
                range_to_subject = np.linalg.norm(subject-camera, axis=1)
                diagnostics["subject_range_change_m"] = float(range_to_subject[-1]-range_to_subject[0])
            diagnostics["initial_right_travel_m"] = float(lateral[-1]) if not relative else None
            diagnostics["lateral_excursion_m"] = float(np.ptp(lateral)) if not relative else None
            steps = np.linalg.norm(np.diff(camera, axis=0), axis=1)
            travel = steps[trusted[:-1] & trusted[1:]].sum() if relative else steps.sum()
            subject_travel = float(np.linalg.norm(np.diff(subject, axis=0), axis=1).sum()) if subject is not None else None
            diagnostics["integrated_camera_travel"] = float(travel)
            diagnostics["integrated_subject_travel"] = subject_travel
            diagnostics["camera_net_displacement"] = float(movement[last_valid])
            diagnostics["subject_net_displacement"] = float(np.linalg.norm(subject[-1]-subject[0])) if subject is not None else None
            if not relative:
                diagnostics["integrated_camera_travel_m"] = float(travel)
                diagnostics["integrated_subject_travel_m"] = subject_travel
                diagnostics["camera_net_displacement_m"] = diagnostics["camera_net_displacement"]
                diagnostics["subject_net_displacement_m"] = diagnostics["subject_net_displacement"]
            diagnostics["camera_to_subject_travel_ratio"] = float(travel/subject_travel) if subject_travel and subject_travel > 1e-6 else None
            diagnostics["net_over_path_length_ratio"] = float(movement[last_valid]/travel) if travel > .001 else None
            forward_directions = -world_r[:, :, 2]
            yaw_angles = np.unwrap(np.arctan2(forward_directions[:, 1], forward_directions[:, 0]))
            diagnostics["net_yaw_deg"] = float(np.degrees(yaw_angles[-1]-yaw_angles[0]))
            significant = np.diff(along)[np.abs(np.diff(along)) > .002]
            diagnostics["view_axis_forward_fraction"] = float(np.mean(significant > 0)) if len(significant) else None
            if not relative:
                diagnostics["world_jumps"] = jumps(camera, world_r, fps)
                diagnostics["world_subject_jumps"] = [
                    item for item in jumps(subject, world_r, fps) if item["kind"] == "translation"
                ] if subject is not None else None
                diagnostics["world_high_frequency"] = high_frequency(camera, world_r, fps)
                high = high_frequency(camera[keys], world_r[keys], key_fps)
                diagnostics["same_cadence_high_frequency"]["world"] = high
                if high and root_high and any(high[var] > .65*root_high[var] and high[var] > level
                                          for var, level in (("translation_m2_s2", .005), ("rotation_deg2_s2", 9.))):
                    warnings.append("world_high_frequency")
        if model != "unobservable" and not with_subject:
            warnings.append("subject_scale_unresolved" if relative else "subject_anchor_missing")
        observable = camera is not None
        reasons = []
        if not observable:
            if self.cut:
                reasons.append("shot_cut")
            elif model_counts["translation"] > 0:
                reasons.append("translation_chain_disconnected")
            else:
                reasons.append("insufficient_static_features")
        world = {
            "status": "observable" if observable else "unobservable",
            "motion_state": model,
            "reason_codes": reasons,
            "purpose": "background_referenced_camera_and_subject_motion",
            "coordinate_system": "blender_z_up_camera_to_world_quaternion_wxyz",
            "unit": "relative" if relative else "m",
            "camera_valid": trusted.tolist() if observable else None,
            "frame0_anchor": {"frame": anchor if with_subject else first_valid if observable else 0,
                              "origin": "subject_pelvis" if with_subject else "initial_camera",
                              "horizontal_facing": "-Y" if with_subject else "initial_camera_axes", "up": "ground_normal_with_level_prior"},
            "camera_positions": [p if ok or not relative else None for p, ok in zip(camera.tolist(), trusted)]
                                if observable else None,
            "camera_quaternions": [q if ok or not relative else None for q, ok in zip(quaternions, trusted)]
                                  if observable else None,
            "subject_positions": subject.tolist() if subject is not None else None,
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
        for _, r, floor, _ in evidence[:12]:
            if floor is not None:
                candidates = [
                    prefix @ n for attitude, n in floor[4]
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

    @staticmethod
    def gaps(trusted):
        missing = np.flatnonzero(np.diff(np.r_[False, ~trusted, False].astype(int)))
        return [list(map(int, (lo, hi-1))) for lo, hi in zip(missing[::2], missing[1::2])]

    @staticmethod
    def interpolate(intervals, centers, attitudes, quality, measured):
        frames = np.arange(intervals[-1]+1)
        world = np.column_stack([np.interp(frames, intervals, axis) for axis in np.asarray(centers).T])
        rotations = [attitudes[0]]
        trusted = np.ones(len(frames), bool)
        for i, (start, end) in enumerate(zip(intervals, intervals[1:])):
            a, b = attitudes[i:i+2]
            rv = cv2.Rodrigues(a.T @ b)[0]
            rotations.extend(a @ cv2.Rodrigues(rv*(step/(end-start)))[0] for step in range(1, end-start+1))
            trusted[start+1:end+1] = quality[i]
        return world, np.asarray(rotations), trusted, measured

    def chain(self, evidence, initial):
        centers, attitudes = [np.zeros(3)], [initial]
        intervals, quality, measured = [0], [], []
        for end, fallback, floor, motion in evidence:
            attitude, center = attitudes[-1], centers[-1]
            rotation = np.eye(3) if motion is None else motion.rotation
            every_rotation = motion is not None and motion.kind != "translation"
            solution = plane_motion(floor[0], -attitude[2]) if floor is not None and not every_rotation else None
            changed = False
            if solution is not None:
                planar_rotation, offset = solution
                height = 1 + center[2]
                step = -attitude @ planar_rotation.T @ offset * height
                if np.linalg.norm(step) <= .32*height and height+step[2] > .25:
                    changed = True
                    measured.append(float(np.linalg.norm(offset)))
                    center = center + step
                    rotation = planar_rotation
            quality.append(every_rotation or changed)
            centers.append(center)
            attitudes.append(attitude @ rotation.T)
            intervals.append(end)
        return self.interpolate(intervals, centers, attitudes, quality, measured)

    def relative_chain(self, evidence, initial):
        intervals = [0]
        rotations = [initial]
        selected = []
        segments = []
        pixels, old_points, plane = np.empty((0,2)), np.empty((0,3)), None
        center = np.zeros(3)
        history = []
        previous_good = True
        for (_, a, b), (end, fallback, floor, motion) in zip(self.edges,evidence):
            attitude = rotations[-1]
            rotation = np.eye(3) if motion is None else motion.rotation
            changed = False
            prior_pixels, prior_points, old_center = pixels, old_points, center
            reference = fallback if motion is None else motion.rotation
            if motion is not None and motion.kind == "translation" and motion.offset is None and floor is not None:
                solution = plane_motion(floor[0], -attitude[2])
                if solution is not None:
                    r, offset = solution
                    motion = Motion("translation", r, motion.residual, motion.inliers,
                                    offset, -attitude[2], motion.source)
            if motion is None or motion.kind == "translation":
                posed = continuing_pose(a,b,pixels,old_points,self.k,reference) if history else None
                if posed is not None:
                    r, step, endpoints, depth = posed
                    travel = np.linalg.norm(step)
                    if travel <= max(4., 5*np.median(history)):
                        rotation, pixels, old_points = r, endpoints, depth
                        center = center-attitude @ rotation.T @ step
                        history.append(float(travel))
                        changed = True
                        # Add fresh depth matches in the already recovered gauge.
                        if motion is not None and motion.offset is not None:
                            linked = relative_translation((a,b), motion, self.k, prior_pixels, prior_points,
                                                          plane, attitude, old_center, True)
                            if linked is not None and abs(np.linalg.norm(linked[0])-travel) < max(.10, .35*travel):
                                missing, _ = overlap(linked[1], pixels, 2.)
                                take = np.ones(len(linked[1]), bool)
                                take[missing] = False
                                pixels = np.vstack((pixels, linked[1][take]))
                                old_points = np.vstack((old_points, linked[2][take]))
                                plane = linked[3]
                if not changed and motion is not None and motion.offset is not None:
                    candidate = relative_translation((a,b), motion, self.k, pixels, old_points,
                                                     plane, attitude, center, bool(history))
                    if candidate is not None:
                        step, new_pixels, new_points, new_plane = candidate
                        travel = np.linalg.norm(step)
                        if not history or travel <= max(5., 6*np.median(history)):
                            pixels, old_points, plane = new_pixels, new_points, new_plane
                            rotation = motion.rotation
                            center = center-attitude @ rotation.T @ step
                            history.append(float(travel))
                            changed = True
                    elif not previous_good:
                        # Reset at a disconnected section; it cannot share a gauge with older motion.
                        segments.append((selected, history))
                        pixels, old_points, plane = pixels[:0], old_points[:0], None
                        center = np.zeros(3)
                        selected, history = [], []
                        candidate = relative_translation((a,b), motion, self.k, pixels, old_points,
                                                         None, attitude, center, False)
                        if candidate is not None:
                            step, pixels, old_points, plane = candidate
                            rotation = motion.rotation
                            center = center-attitude @ rotation.T @ step
                            history.append(float(np.linalg.norm(step)))
                            changed = True
            if not changed:
                ids, previous = overlap(a,pixels)
                pixels, old_points = b[ids], old_points[previous] @ rotation.T
            previous_good = changed or motion is not None and motion.kind != "translation"
            selected.append((len(intervals), center, previous_good))
            rotations.append(attitude @ rotation.T)
            intervals.append(end)
        segments.append((selected, history))
        best, measured = max(segments, key=lambda entry: (
            min(2,len(entry[1])), sum(point[2] for point in entry[0]), len(entry[1])
        ))
        centers = [np.zeros(3)] * len(intervals)
        quality = [False] * (len(intervals)-1)
        value = np.zeros(3)
        for index, position, good in best:
            centers[index] = value = position
            quality[index-1] = good
        if best:
            for index in range(best[-1][0]+1, len(centers)):
                centers[index] = value
        path, attitudes, trusted, measured = self.interpolate(intervals, centers, rotations, quality, measured)
        trusted[0] = bool(best and best[0][0] == 1 and best[0][2])
        if best:
            first_good = next((index for index, _, good in best if good), None)
            if first_good is not None:
                trusted[intervals[first_good-1]] = True
        return path, attitudes, trusted, measured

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
