"""Calibrate square checker tiles when vanishing directions are unavailable."""

import cv2
import numpy as np

from foreground import background_mask, foreground_box

SQUARE = np.float32([[-.5,-.5],[.5,-.5],[.5,.5],[-.5,.5]])


def projective_cells(image):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape
    center = np.array([w/2,h/2])
    allowed = np.full(gray.shape,255,np.uint8)
    allowed[:round(.49*h)] = 0
    allowed[-4:] = 0
    allowed[:,:5] = allowed[:,-5:] = 0
    box = foreground_box(image, True)
    if box is not None:
        allowed &= background_mask(gray,box)
    area = w*h
    part = gray[allowed > 0]
    if not len(part):
        return []
    thresholds = np.unique(np.percentile(part, [15, 32, 48, 62, 77]).astype(int))
    cells = []
    for level in thresholds:
        for white in (True, False):
            binary = (gray > level if white else gray <= level).astype(np.uint8)*255
            binary &= allowed
            binary = cv2.erode(binary, cv2.getStructuringElement(cv2.MORPH_CROSS, (3,3)))
            contours, _ = cv2.findContours(binary, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
            for contour in contours:
                size = cv2.contourArea(contour)
                if not .001*area < size < .10*area:
                    continue
                corners = cv2.approxPolyDP(contour, .025*cv2.arcLength(contour, True), True)
                if len(corners) != 4 or not cv2.isContourConvex(corners):
                    continue
                xy = corners[:, 0].astype(np.float32)
                if np.min(np.linalg.norm(xy-np.roll(xy,1,axis=0),axis=1)) < 12:
                    continue
                at = xy.mean(axis=0)
                if any(np.linalg.norm(at-prev[0]) < 5 for prev in cells):
                    continue
                cv2.cornerSubPix(gray, xy, (5,5), (-1,-1),
                                (cv2.TERM_CRITERIA_COUNT | cv2.TERM_CRITERIA_EPS, 18, .02))
                ring = 1.4*(xy-at)+at
                idx = np.rint(ring).astype(int).clip([0,0],[w-1,h-1])
                if allowed[idx[:, 1],idx[:, 0]].min() == 0:
                    continue
                # At each vertex, extending a diagonal stays in the same color
                # while the two perimeter extensions enter opposite-colored cells.
                pair = xy-at
                side = np.roll(xy,1,axis=0)-xy
                other = np.roll(xy,-1,axis=0)-xy
                vectors = np.stack((pair, pair+side, pair+other), axis=1)
                vectors /= np.maximum(1e-6, np.linalg.norm(vectors,axis=2,keepdims=True))
                samples = xy[:,None]+4*vectors
                light = cv2.remap(gray,samples[:,:,0].astype(np.float32),
                                  samples[:,:,1].astype(np.float32),cv2.INTER_LINEAR).astype(float)
                contrast = (light[:,0]-.5*(light[:,1]+light[:,2]))*(1 if white else -1)
                if (contrast > 10).sum() < 3 or np.median(contrast) < 14:
                    continue
                f2, residual = square_focal((xy-center)/w)
                if (.60**2 < f2 < 2.55**2 and residual < .13):
                    cells.append((at, float(np.sqrt(f2)), float(residual)))
    return cells




def square_focal(corners):
    """Use perpendicular and equal-length sides of a projected square."""
    hmat = cv2.getPerspectiveTransform(SQUARE, np.asarray(corners, np.float32))
    a, b = hmat[:, :2].T
    scale = max(np.linalg.norm(a[:2]), np.linalg.norm(b[:2]))
    if scale < 1e-8:
        return 0., np.inf
    a, b = a/scale, b/scale
    target = -np.array([a[2]*b[2], .5*(a[2]**2-b[2]**2)])
    coeff = np.array([a[:2]@b[:2], .5*(a[:2]@a[:2]-b[:2]@b[:2])])
    leverage = target @ target
    if leverage < .00013:
        return 0., np.inf
    focal_squared = (target@coeff)/leverage
    return focal_squared, np.linalg.norm(coeff-focal_squared*target)


def grid_consensus(images, min_focal, max_focal, default_focal):
    proposals = sorted((focal, i, error) for i, image in enumerate(images)
                       for _, focal, error in projective_cells(image))
    if not proposals:
        return None, 0., 0, 0
    focal_values, frames, _ = np.asarray(proposals).T
    values = np.log(focal_values)
    left = np.searchsorted(values, values-.13, side="right")
    right = np.searchsorted(values, values+.13)
    frame_counts = np.r_[np.zeros((1,len(images)), dtype=int),
                         np.cumsum(frames[:,None] == np.arange(len(images)), axis=0)]
    distinct = ((frame_counts[right]-frame_counts[left]) > 0).sum(axis=1)
    option = np.lexsort((right-left, distinct))[-1]
    best = proposals[left[option]:right[option]]
    count, cells = int(distinct[option]), len(best)
    if count < 4 or cells < max(9, .5*len(proposals)):
        return None, 0., count, cells
    focal = float(np.median([f for f, _, _ in best]))
    residual = float(np.median([e for _, _, e in best]))
    if (residual > .075 or not min_focal <= focal <= max_focal
            or abs(np.log(focal/default_focal)) < .10):
        return None, 0., count, cells
    confidence = min(.89, count/max(1,len(images))*(1-.7*residual))
    return focal, confidence, count, cells
