"""Select and connect calibrated background motion hypotheses."""

from dataclasses import dataclass

import cv2
import numpy as np


@dataclass
class Motion:
    kind: str
    rotation: np.ndarray
    residual: np.ndarray
    inliers: np.ndarray
    offset: np.ndarray | None = None
    normal: np.ndarray | None = None
    source: str = "none"


def cost(residual, parameters, missing_dimension=0):
    # A robust information criterion on pixels. Epipolar distance fits one
    # fewer image coordinate and pays a per-observation dimension penalty.
    count = len(residual)
    return float(np.log1p((residual/.65)**2).sum() +
                 parameters*np.log(count) + missing_dimension*.72*count)


def eight_direction(a, b, k, reference):
    e, mask = cv2.findEssentialMat(a, b, k, cv2.RANSAC, .995, .8, 62)
    if e is None or e.shape != (3, 3):
        return None
    count, r, t, seen, _ = cv2.recoverPose(e, a, b, k, distanceThresh=160., mask=mask)
    seen = seen.ravel() > 0
    if count < max(16, .42*len(a)) or np.trace(reference.T @ r) < 2.988:
        return None
    inverse = np.linalg.inv(k)
    fundamental = inverse.T @ e @ inverse
    pa, pb = np.c_[a, np.ones(len(a))], np.c_[b, np.ones(len(b))]
    la, lb = pa @ fundamental.T, pb @ fundamental
    residual = np.abs(np.sum(pb*la, axis=1))/np.sqrt(
        np.maximum(1e-12, (la[:, :2]**2 + lb[:, :2]**2).sum(axis=1))
    )
    # Measurable parallax after the recovered rotation, in working pixels.
    rotated = pa @ (k @ r @ inverse).T
    parallax = np.linalg.norm(rotated[:, :2]/rotated[:, 2:] - b, axis=1)
    if np.median(parallax[seen]) < .85:
        return None
    return Motion("translation", r, residual, seen, t.ravel(), source="essential")


def projective_translation(a, b, k, rotation, rotation_residual, width, height):
    h, mask = cv2.findHomography(a, b, cv2.RANSAC, 1.15, maxIters=80, confidence=.995)
    if h is None:
        return None
    inliers = mask.ravel() > 0
    if (inliers.sum() < max(16, .58*len(a)) or np.ptp(a[inliers, 0]) < .28*width
            or np.ptp(a[inliers, 1]) < .15*height):
        return None
    residual = np.linalg.norm(cv2.perspectiveTransform(a[:, None], h)[:, 0] - b, axis=1)
    if np.median(rotation_residual[inliers]-residual[inliers]) < .17:
        return None
    _, rotations, offsets, normals = cv2.decomposeHomographyMat(h, k)
    a_cv = (a-k[:2, 2])/k.diagonal()[:2]
    a_cv = np.c_[a_cv, np.ones(len(a_cv))]
    options = []
    for r, offset, normal in zip(rotations, offsets, normals):
        normal, offset = normal.ravel(), offset.ravel()
        if np.linalg.norm(offset) < .001 or np.trace(rotation.T @ r) < 2.985:
            continue
        z = a_cv[inliers] @ normal
        if np.quantile(z, .1) <= .025:
            continue
        options.append((np.trace(rotation.T @ r), r, offset, normal))
    if not options:
        return None
    _, r, offset, normal = max(options, key=lambda entry: entry[0])
    return Motion("translation", r, residual, inliers, offset, normal, "homography")


def choose_motion(a, b, k, rotation, residual, size, height):
    identity = np.linalg.norm(a-b, axis=1)
    candidates = [
        (cost(identity, 0), Motion("stationary", np.eye(3), identity, identity < 1.25, source="identity")),
        (cost(residual, 3), Motion("rotation", rotation, residual, residual < 1.25, source="rotation_homography")),
    ]
    # Rotation-only fits with measurable residuals also compete against translation.
    if np.quantile(residual, .8) > .55:
        planar = projective_translation(a, b, k, rotation, residual, size[0], height)
        if planar is not None:
            candidates.append((cost(planar.residual, 8), planar))
        if np.quantile(residual, .8) > 1.05 and (planar is None or planar.inliers.mean() < .78):
            essential = eight_direction(a, b, k, rotation)
            if essential is not None:
                candidates.append((cost(essential.residual, 5, 1), essential))
    acceptable = [
        (score, motion) for score, motion in candidates
        if motion.inliers.sum() >= max(12, .56*len(a))
        and (motion.kind == "translation" or np.quantile(motion.residual, .8) < 1.10)
    ]
    return min(acceptable, key=lambda entry: entry[0])[1] if acceptable else None


def overlap(a, b, radius=1.6):
    if not len(a) or not len(b):
        return np.empty(0, int), np.empty(0, int)
    distance = ((a[:, None]-b[None, :])**2).sum(axis=2)
    prior = distance.argmin(axis=1)
    current = distance.argmin(axis=0)
    ids = np.flatnonzero((distance[np.arange(len(a)), prior] < radius**2) &
                        (current[prior] == np.arange(len(a))))
    return ids, prior[ids]


def project_points(points, k):
    return points[:, :2]/np.maximum(points[:, 2:], 1e-8)*k.diagonal()[:2]+k[:2, 2]


def relative_translation(edge, motion, k, pixels, old_points, plane, orientation, center, seeded):
    a, b = edge
    ids = np.flatnonzero(motion.inliers)
    a, b = a[ids], b[ids]
    r, offset = motion.rotation, motion.offset
    inverse = np.linalg.inv(k)
    ah = np.c_[a, np.ones(len(a))] @ inverse.T
    bh = np.c_[b, np.ones(len(b))] @ inverse.T
    projection = np.c_[np.eye(3), np.zeros(3)]
    raw = cv2.triangulatePoints(projection, np.c_[r, offset], ah[:, :2].T, bh[:, :2].T)
    with np.errstate(divide="ignore", invalid="ignore"):
        xyz = (raw[:3]/raw[3:]).T
    good = np.isfinite(xyz).all(axis=1) & (xyz[:, 2] > .05)
    good &= (np.where(good[:, None], xyz, 0) @ r.T + offset)[:, 2] > .05
    a, b, xyz = a[good], b[good], xyz[good]
    if len(xyz) < 12:
        return None
    mine, prior = overlap(a, pixels)
    scale = None
    if len(mine) >= 6:
        log_ratios = np.log(old_points[prior, 2]/xyz[mine, 2])
        median = np.median(log_ratios)
        use = np.abs(log_ratios-median) < .36
        if use.sum() >= max(6, .55*len(mine)):
            scale = float(np.exp(np.median(log_ratios[use])))
    if scale is None and plane is not None and motion.normal is not None:
        normal, distance = plane
        # Reuse a plane gauge only when independent direction and depth agree.
        if (orientation @ motion.normal) @ normal > .95 and len(mine) >= 4:
            guess = distance-center @ normal
            measured = xyz[mine, 2]*guess / old_points[prior, 2]
            use = (measured > .65) & (measured < 1.55)
            if guess > .05 and use.sum() >= 4:
                scale = float(guess)
    if scale is None:
        if seeded:
            return None
        scale = 1./max(.002, np.linalg.norm(offset))
    if not np.isfinite(scale) or scale <= 0:
        return None
    if motion.normal is not None:
        normal = orientation @ motion.normal
        plane = (normal, float(center @ normal+scale))
    new = scale*(xyz @ r.T + offset)
    return scale*offset, b, new, plane


def continuing_pose(a, b, pixels, old_points, k, reference):
    ids, prev = overlap(a, pixels)
    if len(ids) < 10 or np.ptp(a[ids, 0]) < .16*k[0, 2]*2:
        return None
    known = old_points[prev]
    seen = b[ids]
    valid, axis, offset, mask = cv2.solvePnPRansac(
        known, seen, k, None, iterationsCount=40, reprojectionError=1.35,
        confidence=.98, flags=cv2.SOLVEPNP_EPNP,
    )
    if not valid or mask is None or len(mask) < max(8, .60*len(ids)):
        return None
    rotation = cv2.Rodrigues(axis)[0]
    offset = offset.ravel()
    if np.trace(rotation.T @ reference) < 2.993:
        return None
    transported = known @ rotation.T + offset
    good = ((transported[:, 2] > .05) &
            (np.linalg.norm(project_points(transported,k)-seen,axis=1) < 1.7))
    if good.sum() < 8:
        return None
    return rotation, offset, seen[good], transported[good]
