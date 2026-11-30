"""Recover subject-relative heading from independent local part observations."""

import numpy as np

from calibrated_joints import yaw_matrices
from face_heading import CV_AXES
from temporal import smooth_with_velocity
from temporal_heading import motion_support


def view_support(data, position, rotation):
    motion = motion_support(data, rotation)
    if motion<=0:
        return 0.
    near, far = np.quantile(np.linalg.norm(position, axis=1), [.1, .9])
    spread = np.log(max(.25, far)/max(.25, near))
    return np.sqrt(motion)*np.clip((spread-.285)/.10, 0., 1.)


def wrapped(angle):
    return np.arctan2(np.sin(angle), np.cos(angle))


def local_heading(angles, weights, index, prior, sigma):
    """Estimate heading and angular speed in bounded windows, including clip ends."""
    count = len(prior)
    radius = min(count-1, max(1, round(4.2*sigma)))
    votes = np.zeros(count)
    confidence = np.zeros(count)
    votes[index], confidence[index] = angles, weights
    windows = np.arange(-radius, radius+1)
    time = windows/sigma
    kernel = np.exp(-.5*time**2)
    fitted = np.zeros(count)
    reliability = np.zeros(count)
    for start in range(0, count, 192):
        stop = min(count, start+192)
        indices = np.arange(start, stop)[:, None]+windows
        valid = (indices>=0)&(indices<count)
        indices = np.clip(indices, 0, count-1)
        evidence = kernel*confidence[indices]*valid
        target = wrapped(votes[indices]-prior[start:stop, None])
        offset, rate = np.zeros(stop-start), np.zeros(stop-start)
        for _ in range(5):
            residual = wrapped(target-offset[:, None]-rate[:, None]*time)
            robust = evidence/(1.+(residual/.25)**2)
            weight = robust.sum(axis=1)
            first = (robust*time).sum(axis=1)
            second = (robust*time**2).sum(axis=1)+.22
            target_local = residual+offset[:, None]+rate[:, None]*time
            a = (robust*target_local).sum(axis=1)
            b = (robust*target_local*time).sum(axis=1)
            denominator = np.maximum(1e-8, weight*second-first**2)
            offset = (a*second-b*first)/denominator
            rate = np.clip((b*weight-a*first)/denominator, -.9, .9)
        coherence = abs((robust*np.exp(1j*residual)).sum(axis=1))/np.maximum(.001, weight)
        fitted[start:stop] = offset
        reliability[start:stop] = np.clip((coherence-.81)/.17, 0., 1.)*np.clip(weight/2.1, 0., 1.)
    return wrapped(fitted), reliability


def refine_part_heading(data, position, rotation, samples, fixed=False, calibrated=False):
    if len(samples)<6:
        return position, rotation, 0
    values = np.asarray(samples)
    index = values[:, 0].astype(int)
    observed = np.asarray([frame["subject"]["observed"] for frame in data["frames"]])[index]
    floor, width = (.57, .37) if calibrated else (.56, .39)
    evidence = np.clip((values[:, 4]-floor)/width, 0., 1.)*observed
    support = evidence.sum()
    if support<(5. if calibrated else 2.1):
        return position, rotation, 0
    right = np.einsum("nij,nj->ni", rotation[index], values[:, 1:4]*CV_AXES)
    correction = -np.arctan2(right[:, 1], right[:, 0])

    # A spatially wrong initial orientation can be consistently off by half
    # a turn. Estimate the clip-wide offset before constraining local changes.
    consensus = evidence @ np.exp(1j*correction)/support
    bias = np.angle(consensus)
    if calibrated:
        agreement = np.clip((abs(bias)-.28)/.31, 0., 1.)*np.clip((abs(consensus)-.71)/.24, 0., 1.)
        common = agreement*np.clip((support/len(evidence)-.41)/.24, 0., 1.)
        motion = .80*agreement
    else:
        common = np.clip((abs(bias)-.20)/.27, 0., 1.)*np.clip((abs(consensus)-.55)/.31, 0., 1.)
        common *= np.clip((support/len(evidence)-.32)/.30, 0., 1.)
        motion = .72*common
    shift = np.full(len(position), common*bias)
    variation = 0. if fixed else max(view_support(data, position, rotation), motion)
    if variation>0.:
        yaw = np.arctan2(rotation[:, 1, 0], rotation[:, 0, 0])
        window = (.42 if calibrated else .32)*data["fps"]
        offset, certainty = local_heading(yaw[index]+correction, evidence, index, yaw+shift, max(.5, window))
        # Calibrated geometry already handles small changes. Require a larger
        # coherent displacement before replacing that estimate from image crops.
        if calibrated:
            magnitude = np.clip((abs(offset)-.13)/.20, 0., 1.)
            shift += offset*certainty**2*magnitude*variation
        else:
            magnitude = .42+.58*np.clip((abs(offset)-.12)/.24, 0., 1.)
            shift += offset*certainty**2*magnitude*variation*1.2
    count = int(np.count_nonzero(abs(shift)>.013))
    if not count:
        return position, rotation, 0
    turn = yaw_matrices(shift)
    return np.einsum("nij,nj->ni", turn, position), turn@rotation, count


def corroborated_turn(rotation, samples, observed, fps):
    values = np.asarray(samples)
    index = values[:, 0].astype(int)
    evidence = np.clip((values[:, 4]-.57)/.37, 0., 1.)*observed[index]
    right = np.einsum("nij,nj->ni", rotation[index], values[:, 1:4]*CV_AXES)
    yaw = np.arctan2(rotation[:, 1, 0], rotation[:, 0, 0])
    measured = yaw[index]-np.arctan2(right[:, 1], right[:, 0])
    offset, certainty = local_heading(measured, evidence, index, yaw, max(.5, .32*fps))
    correction = smooth_with_velocity((offset*certainty**2)[:, None], max(.5, .09*fps),
                                      max(2, round(.16*fps)-1)).ravel()
    return .95*correction*np.clip((abs(correction)-.11)/.09, 0., 1.)
