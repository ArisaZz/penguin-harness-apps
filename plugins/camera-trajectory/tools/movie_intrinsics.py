"""Estimate a fixed viewing calibration from orthogonal ground vanishing lines."""

from itertools import combinations
import math

import cv2
import numpy as np

from tile_intrinsics import grid_consensus

DEFAULT_FOCAL_MM = 35.
SENSOR_WIDTH_MM = 36.
MIN_FOCAL = 24./SENSOR_WIDTH_MM
MAX_FOCAL = 85./SENSOR_WIDTH_MM


def vanishing_pairs(image, detector):
    h,w = image.shape[:2]
    scale = min(1.,400/w)
    shape = round(w*scale),round(h*scale)
    thumb = cv2.resize(image,shape,interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(thumb,cv2.COLOR_BGR2GRAY)
    segments = detector.detect(gray)[0]
    if segments is None:
        return []
    ends = segments.reshape(-1,2,2)
    length = np.linalg.norm(ends[:,1]-ends[:,0],axis=1)
    midpoint = ends.mean(axis=1)
    # Favor floor structure, and leave some room for level views.
    valid = (length>=9) & (midpoint[:,1]>.47*shape[1])
    indices = np.flatnonzero(valid)
    if len(indices)<10:
        return []
    indices = indices[np.argsort(length[indices])[-58:]]
    points = (ends[indices]-np.array(shape)/2)/shape[0]
    homogeneous = np.concatenate((points,np.ones((*points.shape[:2],1))),axis=2)
    lines = np.cross(homogeneous[:,0],homogeneous[:,1])
    lines /= np.linalg.norm(lines[:,:2],axis=1,keepdims=True)
    mids = points.mean(axis=1)
    weights = np.sqrt(length[indices]/9.)
    a,b = np.triu_indices(len(lines),1)
    intersections = np.cross(lines[a],lines[b])
    valid = np.abs(intersections[:,2])>.03
    vp = intersections[valid,:2]/intersections[valid,2:3]
    vp = vp[(np.abs(vp[:,0])<6.)&(vp[:,1]>-2.5)&(vp[:,1]<.18)]
    if not len(vp):
        return []
    distance = np.abs(vp@lines[:,:2].T+lines[:,2])
    spread = np.linalg.norm(vp[:,None,:]-mids,axis=2)
    support = (distance<.019*np.maximum(spread,.08))
    strength = support@weights
    peaks = []
    for best in np.argsort(strength)[::-1]:
        ids = support[best]
        if ids.sum()<4 or np.ptp(mids[ids,0])<.13:
            continue
        if any(np.count_nonzero(ids & old)>.32*min(ids.sum(),old.sum()) for _,old,_ in peaks):
            continue
        local = lines[ids] * weights[ids,None] / np.maximum(spread[best,ids,None],.12)
        _,_,vt = np.linalg.svd(local,full_matrices=False)
        if abs(vt[-1,2])<.05:
            continue
        center = vt[-1,:2]/vt[-1,2]
        if np.linalg.norm(center-vp[best])>.22:
            continue
        peaks.append((center,ids,float(strength[best])))
        if len(peaks)==6:
            break
    candidates = []
    for (p,mask1,s1),(q,mask2,s2) in combinations(peaks,2):
        if p[0]*q[0]>=-.015 or abs(p[1]-q[1])>.14*abs(p[0]-q[0]):
            continue
        if np.count_nonzero(mask1 & mask2)>1:
            continue
        horizon = (p[0]*q[1]-q[0]*p[1])/(p[0]-q[0])
        if not -1.8<horizon<.09:
            continue
        f2 = -float(p@q)
        if not (MIN_FOCAL*.88)**2 <= f2 <= (MAX_FOCAL*1.12)**2:
            continue
        candidates.append((p,q,math.sqrt(s1*s2),math.sqrt(f2)))
    return sorted(candidates,key=lambda row:-row[2])[:4]


def consensus(pairs, total):
    """Use a common lens across views, and only fit a well-constrained center."""
    if not pairs:
        return None,0.,0
    candidates = [candidate[3] for frame in pairs for candidate in frame]

    def supporters(f):
        groups = []
        for frame in pairs:
            nearby = [row for row in frame if abs(math.log(row[3]/f)) < .14]
            if nearby:
                groups.append(max(nearby,key=lambda r:r[2]*math.exp(-14*math.log(r[3]/f)**2)))
        return groups

    choices = [supporters(f) for f in candidates]
    rows = max(choices,key=lambda group:(len(group),sum(row[2] for row in group)))
    ratio = len(rows)/total
    if len(rows)<max(4, math.ceil(.44*total)) or len(rows)<.65*len(pairs):
        return None,min(.39,ratio),len(rows)
    p,q,weights,f = (np.asarray(items) for items in zip(*rows))
    midpoint = float(np.median(f))
    dispersion = float(np.median(np.abs(np.log(f/midpoint))))
    confidence = float(np.clip(ratio*(1-3.5*dispersion),0,1))
    if not MIN_FOCAL<=midpoint<=MAX_FOCAL or dispersion>.075 or confidence<.50:
        return None,confidence,len(rows)

    offset = np.zeros(2)
    estimated = False
    sums = p+q
    squared = -np.einsum("ni,ni->n",p,q)
    centered = sums-sums.mean(axis=0)
    singular = np.linalg.svd(centered,compute_uv=False)
    if len(rows)>=6 and singular[-1]>.26 and singular[0]<22*singular[-1]:
        design = np.c_[np.ones(len(rows)),sums]
        penalty = np.diag([0.,1.4,2.8])
        linear = np.linalg.solve(design.T@design+penalty,design.T@squared)
        center = -linear[1:]
        fit = squared+sums@center
        implied = float(np.median(fit)-center@center)
        if (np.all(np.abs(center)<[.065,.045]) and MIN_FOCAL**2<=implied<=MAX_FOCAL**2
                and np.median(np.abs(fit-np.median(fit)))<.78*np.median(np.abs(squared-np.median(squared)))):
            offset = center
            midpoint = math.sqrt(implied)
            estimated = True
    return (midpoint,offset,estimated),confidence,len(rows)


def calibrate_video(path, width, height, *, allow_grid=True):
    capture = cv2.VideoCapture(str(path),cv2.CAP_FFMPEG,[cv2.CAP_PROP_N_THREADS,1])
    length = capture.get(cv2.CAP_PROP_FRAME_COUNT)
    groups = []
    thumbnails = []
    sampled = 0
    detector = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD)
    try:
        if math.isfinite(length) and length>0:
            last = min(int(.85*(length-1)),105)
            frames = set(np.linspace(0,last,10).astype(int))
            for index in range(last+1):
                if not capture.grab():
                    break
                if index not in frames:
                    continue
                ok,img = capture.retrieve()
                if ok:
                    sampled += 1
                    result = vanishing_pairs(img,detector)
                    if result:
                        groups.append(result)
                    if allow_grid:
                        h, w = img.shape[:2]
                        scale = min(1., 640/max(w,h))
                        thumbnails.append(cv2.resize(img, (round(w*scale),round(h*scale)),
                                                     interpolation=cv2.INTER_AREA))
    finally:
        capture.release()
    fit,quality,used = consensus(groups,sampled) if sampled else (None,0.,0)
    source = "ground-vanishing-points" if fit is not None else "default-35mm"
    cells = 0
    if fit is None and len(thumbnails) >= 4:
        grid_focal, grid_quality, grid_used, cells = grid_consensus(
            thumbnails, MIN_FOCAL, MAX_FOCAL, DEFAULT_FOCAL_MM/SENSOR_WIDTH_MM)
        if grid_focal is not None:
            fit = grid_focal, np.zeros(2), False
            quality, used = grid_quality, grid_used
            source = "square-tile-grid"
    focal,cx,cy = DEFAULT_FOCAL_MM, width/2, height/2
    calibrated = {}
    if fit is not None:
        normalized,center,estimated = fit
        focal = normalized*SENSOR_WIDTH_MM
        cx += float(center[0]*width)
        cy += float(center[1]*width)
        calibrated = {"fx":normalized*width,"fy":normalized*width,"cx":cx,"cy":cy}
    else:
        estimated = False
    return calibrated,{
        "source":source,
        "confidence":quality,"focal_mm_equivalent":focal,
        "principal_point_estimated":estimated,"principal_x_px":cx,"principal_y_px":cy,
        "support_frames":used,"sampled_frames":sampled,"grid_support_cells":cells,
    }
