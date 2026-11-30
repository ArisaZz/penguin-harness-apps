"""Use a supported metric camera path to constrain a temporarily hidden actor."""

import numpy as np

from calibrated_joints import yaw_matrices
from face_heading import CV_AXES
from part_heading import wrapped
from temporal import gaussian


def separate_actor(data, position, rotation, samples, camera, attitude, camera_valid):
    n = len(position)
    fps = data["fps"]
    seen = np.asarray([row["subject"]["observed"] for row in data["frames"]])
    world_support = camera_valid & seen
    if (~seen).sum()<max(5, .20*fps) or world_support.mean()<.43 or len(samples)<10:
        return position, rotation, 0
    measurements = np.asarray(samples)
    index = measurements[:, 0].astype(int)
    keep = world_support[index] & (measurements[:, 4]>.775)
    if keep.sum()<max(9, .19*len(index)):
        return position, rotation, 0
    frames = index[keep]
    right = np.einsum("nij,nj->ni", attitude[frames], measurements[keep, 1:4]*CV_AXES)
    angle = np.arctan2(right[:, 1], right[:, 0])
    vote = np.mean(np.exp(1j*angle))
    if abs(vote)<.78:
        return position, rotation, 0
    center = np.angle(vote)
    relative = wrapped(angle-center)
    coherent = abs(relative)<.62
    if coherent.sum()<max(8, .65*len(relative)):
        return position, rotation, 0
    clock = np.arange(n)
    person_angle = np.interp(clock, frames[coherent], relative[coherent])
    world_heading = np.arctan2(attitude[:, 1, 0], attitude[:, 0, 0])
    root_heading = np.arctan2(rotation[:, 1, 0], rotation[:, 0, 0])
    target = center+gaussian(person_angle[:, None], max(1., .36*fps)).ravel()
    discrepancy = wrapped(target-world_heading+root_heading)
    if np.quantile(abs(discrepancy), .80)<.24:
        return position, rotation, 0

    sensor = -np.einsum("ni,nij->nj", position, rotation)
    observed_body = camera+np.einsum("nij,nj->ni", attitude, sensor)
    body_spread = np.linalg.norm(observed_body-np.median(observed_body[world_support], axis=0), axis=1)
    spread = np.quantile(body_spread[world_support], .75)
    size = data["subject_height_m"]/1.65
    if spread>.44*size:
        return position, rotation, 0
    good = world_support & (body_spread<max(.44*size, spread)) & (abs(person_angle)<.62)
    if good.sum()<max(8, .30*n):
        return position, rotation, 0
    observed = np.flatnonzero(good)
    smooth_body = np.column_stack([np.interp(clock, observed, component[observed]) for component in observed_body.T])
    smooth_body = gaussian(smooth_body, max(1., .36*fps))
    covered = np.flatnonzero(camera_valid)
    fill_camera = np.column_stack([np.interp(clock, covered, component[covered]) for component in camera.T])
    derived_position = np.einsum("nji,nj->ni", yaw_matrices(target), fill_camera-smooth_body)
    width = max(1, round(fps*.27))
    # Fade around an observation gap, and limit wider corrections to angles
    # where the two independent ways of estimating motion strongly disagree.
    padded = np.r_[True, seen, True]
    gaps = np.flatnonzero(padded[1:]!=padded[:-1]).reshape(-1, 2)
    # Full adoption for large disagreements also avoids fractional turns
    # jumping when the wrapped difference crosses the half-turn boundary.
    mix = np.clip((abs(discrepancy)-.10)/.43, 0., 1.)
    for first, last in gaps:
        if last-first<max(4, .14*fps):
            continue
        start, stop = max(0, first-width), min(n, last+width)
        fade = np.minimum(1., (clock[start:stop]-start+1)/max(1, first-start))
        fade *= np.minimum(1., (stop-clock[start:stop])/max(1, stop-last))
        mix[start:stop] = np.maximum(mix[start:stop], fade)
    support = np.clip(gaussian(camera_valid[:, None], max(1., .24*fps)).ravel()/.84, 0., 1.)
    angular_support = np.maximum(support, np.clip((abs(discrepancy)-.72)/.55, 0., 1.))
    turn = yaw_matrices(-mix*angular_support*discrepancy)
    updated = np.einsum("nij,nj->ni", turn, position)
    translation = support*np.maximum(mix, .62)
    updated += (derived_position-updated)*translation[:, None]
    return updated, turn@rotation, int(np.count_nonzero(translation))
