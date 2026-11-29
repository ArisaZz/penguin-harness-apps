"""Refine fixed video intrinsics from a floor lattice or a verified proxy prior."""

import cv2
import numpy as np

from floor_signature import flat_render_support, suitable_proxy_view
from lattice_calibration import best_lattice, collect_cells, consensus, focal_estimate
from occlusion import presence_score
from pose_crop import pose_patch
from subject_pose import forward, load_network


def sample_views(path):
    capture = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG, [cv2.CAP_PROP_N_THREADS, 1])
    images = []
    try:
        count = capture.get(cv2.CAP_PROP_FRAME_COUNT)
        if not np.isfinite(count) or count < 2:
            return images
        indices = set(np.linspace(0, min(int(count) - 1, 116), 12).astype(int))
        for i in range(max(indices) + 1):
            if not capture.grab():
                break
            if i not in indices:
                continue
            ok, image = capture.retrieve()
            if ok:
                h, w = image.shape[:2]
                scale = min(1., 960 / max(w, h))
                if scale < 1.:
                    image = cv2.resize(image, (round(w*scale), round(h*scale)), interpolation=cv2.INTER_AREA)
                images.append(image)
    finally:
        capture.release()
    return images


def lattice_focal(images, previous, refine):
    rows = []
    for i, image in enumerate(images):
        h, w = image.shape[:2]
        size = 640, round(640*h/w)
        small = cv2.resize(image, size, interpolation=cv2.INTER_AREA)
        fit = best_lattice(collect_cells(small), small.shape)
        if fit is None:
            continue
        _, homography, residual = fit
        focal = focal_estimate(homography, (size[0]/2,size[1]/2), size[0])
        rows.append({"frame":i,"p80_px":residual,"focal":focal})
    value, count = consensus(rows)
    if value is None:
        return None, 0
    if refine:
        # Existing geometric estimates require stronger, independent evidence.
        coherent = [row["focal"][0] for row in rows if row["focal"] is not None and row["p80_px"]<.85
                    and abs(np.log(row["focal"][0]/value))<.028]
        if len(coherent) < 4:
            return None, 0
        value, count = float(np.median(coherent)), len(coherent)
    if abs(np.log(value/previous)) < (.024 if refine else .080) or not 23.8 <= value <= 85.3:
        return None, 0
    return float(np.clip(value, 24, 85)), count


def focal_support(location, uncertainty):
    use = uncertainty < .190
    if use.sum() >= max(4, .52*len(location)):
        typical = np.median(location[use])
        if np.quantile(abs(location[use]-typical), .80) <= .145 and np.median(uncertainty[use]) <= .155:
            return use
    # A cropped subject can bias the prior late in the shot. Recover a focal
    # from a coherent opener or a majority cluster when uncertainty allows it.
    opening = (np.arange(len(location))<5) & (uncertainty<.265)
    if opening.sum()>=4 and np.ptp(location[opening])<.130 and np.median(uncertainty[opening])<.217:
        return opening
    fits = np.abs(location[:,None]-location[None,:]) < .123
    viable = uncertainty < .215
    vote = (fits*viable[None,:]).sum(axis=1)
    cluster = fits[np.argmax(vote)] & viable
    if cluster.sum()>=max(6,.56*len(location)) and np.median(uncertainty[cluster])<.155:
        return cluster
    return None


def proxy_prior(images):
    network = load_network("proxy-focal.onnx")
    samples=[]
    for image in images:
        small = cv2.resize(image,(144,80),interpolation=cv2.INTER_AREA)
        blob = np.ascontiguousarray(small.transpose(2,0,1)[None],dtype=np.float32)/255-.5
        location,raw = forward(network,blob)[0].reshape(2)
        samples.append((float(location),float(.045+np.logaddexp(0.,raw))))
    location, uncertainty = np.asarray(samples).T
    if not (np.isfinite(location).all() and np.isfinite(uncertainty).all()):
        return None, 0., 0
    supported = focal_support(location, uncertainty)
    if supported is None:
        return None, 0., 0
    value = float(np.clip(42*np.exp(np.median(location[supported])),24,85))
    if abs(np.log(value/35)) < .085:
        return None, 0., 0
    pose_net = load_network("proxy-presence.onnx")
    present = 0
    for image in images:
        h, w = image.shape[:2]
        k = centered_calibration(w,h,value)
        matrix = np.array([[k["fx"],0.,k["cx"]],[0.,k["fy"],k["cy"]],[0.,0.,1.]])
        if presence_score(pose_net, pose_patch(image,matrix)) > .82:
            present += 1
            if present==2:
                count = int(supported.sum())
                quality = float(supported.mean()*np.exp(-np.median(uncertainty[supported])))
                return value, quality, count
    return None, 0., 0


def centered_calibration(width, height, focal):
    pixels = float(focal*width/36)
    return {"fx":pixels,"fy":pixels,"cx":width/2,"cy":height/2}


def refine_video_lens(path, width, height, intrinsics, details):
    images = sample_views(path)
    possible = [frame for frame in images if flat_render_support(frame) or suitable_proxy_view(frame)]
    if len(possible)<4:
        return intrinsics, details
    fallback = details["source"]=="default-35mm"
    value, count = lattice_focal(images, details["focal_mm_equivalent"], refine=not fallback)
    quality = count/len(images)
    source = "tile-lattice"
    if value is None and fallback and len(possible)>=.5*len(images):
        value, quality, count = proxy_prior(possible)
        source = "proxy-focal-prior"
    if value is None:
        return intrinsics, details
    calibration = centered_calibration(width,height,value)
    return calibration, {**details,"source":source,"confidence":quality,"focal_mm_equivalent":value,
                         "support_frames":count,"sampled_frames":len(images),"principal_point_estimated":False,
                         "principal_x_px":calibration["cx"],"principal_y_px":calibration["cy"]}
