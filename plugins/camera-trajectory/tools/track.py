"""Estimate metric camera poses relative to a moving subject, on CPU."""

import argparse
import json
from itertools import chain, islice
import math
import os
from pathlib import Path
from time import perf_counter_ns, process_time_ns

for variable in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ[variable] = "1"

import cv2
import numpy as np

from floor_signature import flat_render_support, suitable_proxy_view, verified_proxy_views
from detail_heading import DetailHeading, PartHeadingObservations
from lens_refinement import refine_video_lens
from foreground import background_mask, foreground_box
from ground import ground_step, vanishing_axes
from movie_intrinsics import calibrate_video
from movie_subject import MovieSubject, foreground_features
from precision_pose import VARIANTS as PRECISION_VARIANTS, VIEW_VARIANTS, precise_track
from pose_crop import REFERENCE_HEIGHT
from silhouette import silhouette_anchor
from subject_pose import SubjectPose
from temporal import constrain_movie_depth, stabilize
from world_track import WorldTrack
import progress

cv2.setNumThreads(1)
cv2.ocl.setUseOpenCL(False)

DEFAULT_IMAGE_VARIANT = "views-review"

CV_TO_BLENDER = np.diag([1.,-1.,-1.])
LEVEL = np.array([[1.,0.,0.],[0.,0.,1.],[0.,-1.,0.]])
LK_OPTIONS = dict(winSize=(17,17), maxLevel=2,
                  criteria=(cv2.TERM_CRITERIA_COUNT | cv2.TERM_CRITERIA_EPS,18,.03))


def matrix(k):
    return np.array([[k["fx"],0,k["cx"]],[0,k["fy"],k["cy"]],[0,0,1.]],dtype=np.float64)


def quaternion(rotation):
    diagonal = rotation.diagonal()
    magnitude = np.sqrt(np.maximum(0., 1 + np.r_[diagonal.sum(), 2*diagonal-diagonal.sum()]))
    w, x, y, z = np.argmax(magnitude) == np.arange(4)
    a, b, c = rotation
    axis = magnitude.max() * 2
    if w:
        q = np.array([axis/4,(c[1]-b[2])/axis,(a[2]-c[0])/axis,(b[0]-a[1])/axis])
    elif x:
        q = np.array([(c[1]-b[2])/axis,axis/4,(a[1]+b[0])/axis,(a[2]+c[0])/axis])
    elif y:
        q = np.array([(a[2]-c[0])/axis,(a[1]+b[0])/axis,axis/4,(b[2]+c[1])/axis])
    else:
        q = np.array([(b[0]-a[1])/axis,(a[2]+c[0])/axis,(b[2]+c[1])/axis,axis/4])
    return q/np.linalg.norm(q)


def rotate(vector):
    return cv2.Rodrigues(np.asarray(vector,dtype=np.float64))[0]


def image_reader(directory):
    paths = sorted(p for p in Path(directory).iterdir() if p.suffix.lower() in (".png",".jpg",".jpeg"))
    progress.frame_count(len(paths))
    for index,path in enumerate(paths,1):
        frame = cv2.imread(str(path))
        if frame is None:
            raise ValueError(f"Unreadable image: {path.name}")
        progress.frames("decode",index)
        yield frame


def video_open(path):
    capture = cv2.VideoCapture(str(path),cv2.CAP_FFMPEG,[cv2.CAP_PROP_N_THREADS,1])
    if not capture.isOpened():
        capture.release()
        capture = cv2.VideoCapture(str(path))
    w = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = capture.get(cv2.CAP_PROP_FPS)
    if not capture.isOpened() or min(w,h,fps) <= 0:
        capture.release()
        raise ValueError("Video has no readable stream")
    frame_total = capture.get(cv2.CAP_PROP_FRAME_COUNT)
    progress.frame_count(max(0,round(frame_total)) if math.isfinite(frame_total) else 0)

    def frames():
        count = 0
        try:
            while True:
                ok, frame = capture.read()
                if not ok:
                    break
                count += 1
                progress.frames("decode",count)
                yield frame
        finally:
            capture.release()

    return frames(), {"width":w,"height":h,"fx":w*35/36,"fy":w*35/36,
                      "cx":w/2,"cy":h/2,"fps":fps,"estimated":True}


def movie_open(path, focal_mm=None):
    images,k = video_open(path)
    if focal_mm is not None:
        focal = focal_mm*k["width"]/36
        k.update(fx=focal,fy=focal,estimated=False)
        k["_lens"] = ({
            "source":"supplied-focal", "confidence":None, "focal_mm_equivalent":focal_mm,
            "principal_point_estimated":False, "principal_x_px":k["cx"], "principal_y_px":k["cy"],
        },0.,0.)
        return images,k
    cpu,wall = process_time_ns(),perf_counter_ns()
    calibrated,details = calibrate_video(path,k["width"],k["height"])
    calibrated,details = refine_video_lens(path,k["width"],k["height"],calibrated,details)
    k.update(calibrated)
    k["_lens"] = (details,(process_time_ns()-cpu)/1e6,(perf_counter_ns()-wall)/1e6)
    return images,k


def box_anchor(box, k, height):
    x,y,w,h = box
    depth = np.clip(k[1,1]*height/max(h,1),.55,120.)
    return np.array([x+w*.5,y+h*.535,depth])


def features(gray, mask, count=185):
    corners = cv2.goodFeaturesToTrack(gray,count,.009,7,mask=mask,blockSize=5)
    return np.empty((0,2),np.float32) if corners is None else corners.reshape(-1,2)


def follow(previous, gray, points, mask):
    if not len(points):
        return np.empty(0,dtype=int),points
    current, status, _ = cv2.calcOpticalFlowPyrLK(previous,gray,points,None,**LK_OPTIONS)
    backwards, back_status, _ = cv2.calcOpticalFlowPyrLK(gray,previous,current,None,**LK_OPTIONS)
    x,y = np.clip(np.rint(current),[0,0],[gray.shape[1]-1,gray.shape[0]-1]).astype(int).T
    inside = ((current[:,0]>=1)&(current[:,0]<gray.shape[1]-1)&
              (current[:,1]>=1)&(current[:,1]<gray.shape[0]-1))
    ok = (inside & (status[:,0]>0) & (back_status[:,0]>0)
          & (np.linalg.norm(backwards-points,axis=1)<.9) & (mask[y,x]>0))
    return np.flatnonzero(ok),current[ok]


def normalized(points, k):
    rays = np.c_[(points-k[:2,2])/k.diagonal()[:2],np.ones(len(points))]
    return rays/np.linalg.norm(rays,axis=1)[:,None]


def polar(array):
    u,_,v = np.linalg.svd(array)
    u[:,-1] *= np.linalg.det(u@v)
    return u@v


def relative_pose(a,b,k,iterations=55):
    if len(a)<12:
        return None,None
    essential, mask = cv2.findEssentialMat(a,b,k,cv2.RANSAC,.995,1.05,iterations)
    if essential is not None and essential.shape == (3,3):
        good, rotation, _, inliers, _ = cv2.recoverPose(essential,a,b,k,distanceThresh=200.,mask=mask)
        if good >= max(10,len(a)*.22) and np.trace(rotation)>2.982:
            # Sampson distance is reported in pixels at the working resolution.
            kinv = np.linalg.inv(k)
            f = kinv.T @ essential @ kinv
            aa, bb = np.c_[a,np.ones(len(a))],np.c_[b,np.ones(len(b))]
            fb, fa = aa@f.T,bb@f
            use = inliers.ravel()>0
            dist = np.abs(np.sum(bb*fb,axis=1))/np.sqrt(
                np.maximum(1e-12,np.sum(fb[:,:2]**2 + fa[:,:2]**2,axis=1)))
            return rotation,("essential",float(np.median(dist[use])),good)
    u,v = normalized(a,k), normalized(b,k)
    guess = polar(v.T@u)
    residual = np.linalg.norm(u@guess.T-v,axis=1)
    use = residual<=np.percentile(residual,58)
    r = polar(v[use].T@u[use])
    if np.trace(r)>2.974:
        return r,("bearing",float(np.median(residual[use])*k[0,0]),int(use.sum()))
    return None,None


def movie_input(images, intrinsics, subject_height, world):
    # Replay every decoded frame after the opening and optional second probe.
    source=iter(images)
    opening=list(islice(source,7))
    started=process_time_ns(),perf_counter_ns()
    probes=opening[::3]
    use_proxy=sum(suitable_proxy_view(f) for f in probes)>=2
    verified_proxy=False
    late_proxy=False
    buffered=[]
    reading_cpu=reading_wall=0
    if not use_proxy and len(opening)>=4:
        k=matrix(intrinsics)
        verified_proxy=verified_proxy_views(probes,k)
        use_proxy=verified_proxy
        if not use_proxy and len(probes)==3 and sum(flat_render_support(frame) for frame in probes)>=2:
            # A proxy can be hidden at the opening. Only defer the decision if
            # flat regions already support the hypothesis. Bound extra RGB memory.
            count=min(48,32_000_000//(opening[0].shape[0]*opening[0].shape[1]))
            if count>=27:
                read_at=process_time_ns(),perf_counter_ns()
                buffered=list(islice(source,count))
                reading_cpu=process_time_ns()-read_at[0]
                reading_wall=perf_counter_ns()-read_at[1]
                late=buffered[8::9]
                if len(late)>=3 and sum(flat_render_support(frame) for frame in late)>=len(late)-1:
                    late_proxy=verified_proxy_views(late,k)
                    use_proxy=verified_proxy=late_proxy
    cpu=(process_time_ns()-started[0]-reading_cpu)/1e6
    wall=(perf_counter_ns()-started[1]-reading_wall)/1e6
    k = dict(intrinsics)
    lens = k.pop("_lens",None)
    if use_proxy:
        world.movie_heading = PartHeadingObservations(reflect=True)
    result=_track(chain(opening,buffered,source),k,
                  "views-review" if use_proxy else "movie-generic",subject_height,world,
                  refine_video_pose=use_proxy and k.get("estimated",False), detail_heading=world.movie_heading)
    d=result["diagnostics"]
    d.update(variant="movie",movie_backend="proxy-geometry" if use_proxy else "general-video",
             movie_probe_cpu_ms=cpu,rendered_subject_verified=verified_proxy,late_proxy_verified=late_proxy)
    if lens:
        details,calibration_cpu,calibration_wall = lens
        d["lens"] = details
        d["movie_calibration_cpu_ms"] = calibration_cpu
        cpu += calibration_cpu
        wall += calibration_wall
    d["latency_ms"]+=cpu/len(result["frames"])
    d["wall_latency_ms"]+=wall/len(result["frames"])
    return result


def track(images, intrinsics, variant=DEFAULT_IMAGE_VARIANT, subject_height=None):
    world = WorldTrack(follow)
    detail = DetailHeading() if variant=="views-review" and not intrinsics.get("estimated",False) else None
    result = _track(images, intrinsics, variant, subject_height, world, detail_heading=detail)
    cpu, wall = process_time_ns(), perf_counter_ns()
    world.fit(result, quaternion, detail)
    count = len(result["frames"])
    result["diagnostics"]["world_fit_cpu_ms"] = (process_time_ns()-cpu)/1e6/count
    result["diagnostics"]["latency_ms"] += result["diagnostics"]["world_fit_cpu_ms"]
    result["diagnostics"]["wall_latency_ms"] += (perf_counter_ns()-wall)/1e6/count
    return result


def _track(images, intrinsics, variant, subject_height, world, refine_video_pose=False, detail_heading=None):
    if variant=="movie":
        return movie_input(images,intrinsics,subject_height,world)
    if subject_height is None:
        subject_height = REFERENCE_HEIGHT if variant in VIEW_VARIANTS else 1.74
    if variant in PRECISION_VARIANTS:
        def baseline(source, k, name, height):
            return _track(source,k,name,height,world)
        return precise_track(images,intrinsics,variant,subject_height,baseline,quaternion,matrix,
                             background_mask,foreground_box,refine_video_pose,detail_heading)
    use_ground = variant != "baseline"
    use_silhouette = variant not in ("baseline","ground")
    use_smoothing = variant not in ("baseline","ground","silhouette")
    use_axes = variant in ("axes","axes-pose")
    use_pose = variant in ("pose","axes-pose","movie-generic","movie-dense")
    use_movie = variant in ("movie-generic","movie-dense")
    measure_translation = variant == "smooth-review"
    lines = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD) if use_axes else None
    k0 = matrix(intrinsics)
    fps = float(intrinsics["fps"])
    if (not np.isfinite(k0).all() or not math.isfinite(fps) or not math.isfinite(subject_height)
            or min(k0[0,0],k0[1,1],fps,subject_height)<=0):
        raise ValueError("Intrinsics, frame rate and subject height must be positive and finite")
    predictor = SubjectPose(fps) if use_pose and not use_movie else None
    movie = (MovieSubject(fps, .49, .20) if variant == "movie-dense" else MovieSubject(fps)) if use_movie else None
    previous_gray = None
    orientation = LEVEL @ rotate([-.095 if use_ground else .095,0,0])
    frames, times, wall, reprojection = [], [], [], []
    depth_evidence = []
    previous_box = None
    shot = 0
    body_points = np.empty((0,2),np.float32)
    for index, image in enumerate(images):
        start, elapsed = process_time_ns(),perf_counter_ns()
        h,w = image.shape[:2]
        if index == 0:
            if intrinsics.get("width",w)!=w or intrinsics.get("height",h)!=h:
                raise ValueError("Image dimensions do not match intrinsics")
            size = (w,h)
            scale = min(1.,400/max(size))
            target = tuple(round(x*scale) for x in size)
            k = np.diag([target[0]/w,target[1]/h,1.]) @ k0
        if (w,h)!=size:
            raise ValueError("Image size changed within the clip")
        image = cv2.resize(image,target,interpolation=cv2.INTER_AREA) if target!=size else image
        gray = cv2.cvtColor(image,cv2.COLOR_BGR2GRAY)
        movie_anchor, movie_axis, movie_method = None, None, None
        box = None
        if movie:
            body_before = body_after = np.empty((0,2),np.float32)
            if previous_gray is not None:
                all_valid = np.full(gray.shape,255,np.uint8)
                tracked = np.vstack((points,body_points))
                ids, flow = follow(previous_gray,gray,tracked,all_valid)
                background = ids < len(points)
                body_before,body_after = tracked[ids[~background]],flow[~background]
                ids,flow = ids[background],flow[background]
                if len(ids)<max(10,.15*len(points)) and np.mean(cv2.absdiff(gray,previous_gray))>32:
                    movie.reset()
                    previous_gray = None
                    orientation = LEVEL @ rotate([-.095,0,0])
                    previous_box = None
                    shot += 1
            box,movie_anchor,movie_axis,movie_method = movie.update(
                image,gray,k,subject_height,index,body_before,body_after,
                (previous_gray,points[ids],flow) if previous_gray is not None else None)
            depth_evidence.append(movie.depth_sample)
        else:
            box = foreground_box(image,use_silhouette,previous_box)
        observed = box is not None and movie_method not in ("carry","weak-flow")
        pose = predictor.sample(image,k,subject_height,index,box) if predictor else None
        recent = predictor.last if predictor and index-predictor.last_index<.30*fps else None
        if pose is not None:
            box, observed = pose[0], True
        elif recent is not None and not observed:
            box, observed = recent[0], False
        if box is None:
            box = previous_box if previous_box is not None else np.array([.40*target[0],.37*target[1],.2*target[0],.52*target[1]])
        progress.frames("foreground",index+1)
        mask = background_mask(gray,box)
        measurement = None
        ground_translation = None
        if previous_gray is not None:
            if movie:
                pix = np.rint(flow).astype(int)
                keep = mask[pix[:,1],pix[:,0]]>0
                kept,moved = ids[keep],flow[keep]
            else:
                kept,moved = follow(previous_gray,gray,points,mask)
            planar = ground_step(points[kept],moved,k,orientation,target[1],measure_translation) if use_ground else None
            if planar is not None:
                orientation,measurement = planar[:2]
                ground_translation = planar[2].tolist() if measure_translation else None
            else:
                step,measurement = relative_pose(points[kept],moved,k,28) if movie else relative_pose(points[kept],moved,k)
                if step is not None and np.linalg.norm(step@step.T-np.eye(3))<1e-5:
                    orientation = orientation @ step.T
        if use_axes and index%7==0:
            fixed = vanishing_axes(gray,mask,k,orientation,lines)
            if fixed is not None:
                drift = cv2.Rodrigues(fixed @ orientation.T)[0].ravel()
                orientation = rotate(np.clip(drift,-.35,.35)*.55) @ orientation
        points = features(gray,mask,128 if movie else 185)
        world.push(index,gray,mask,points,k,shot)
        if movie:
            body_points = foreground_features(gray,movie.box)
        previous_gray,previous_box = gray,box
        heading = None
        if movie_anchor is not None:
            anchor = movie_anchor
            if movie_axis is not None:
                lateral = orientation @ movie_axis
                if np.linalg.norm(lateral[:2])>.12:
                    heading = math.atan2(lateral[1],lateral[0])
        elif pose is not None:
            anchor = pose[1]
            if pose[2] is not None:
                lateral = orientation @ pose[2]
                if np.linalg.norm(lateral[:2])>.12:
                    heading = math.atan2(lateral[1],lateral[0])
        elif recent is not None and not observed:
            anchor = recent[1]
        else:
            anchor = silhouette_anchor(image,box,k,orientation,subject_height) if observed and use_silhouette else None
        if anchor is None:
            anchor = box_anchor(box,k,subject_height)
        ray = np.r_[(anchor[:2]-k[:2,2])/k.diagonal()[:2],1.]
        position = -orientation @ ray * anchor[2]
        q = quaternion(orientation @ CV_TO_BLENDER)
        if frames and q @ frames[-1]["quaternion"] < 0:
            q = -q
        mode,error,inliers = measurement or ("unobserved",None,0)
        if error is not None:
            reprojection.append(error)
        frames.append({"frame":index,"t":index/fps,"shot":shot,"position":position.tolist(),"quaternion":q.tolist(),
                       "subject":{"box":(box/np.array([*target,*target])).tolist(),
                                  "anchor":(anchor[:2]/target).tolist(),"depth_m":float(anchor[2]),
                                  "observed":observed,
                                  **({"confidence":float(movie.inferred_confidence)} if movie else {}),
                                  "method":movie_method or ("pose" if pose is not None else ("silhouette" if observed else "carry")),
                                  "heading_rad":heading},
                       "background":{"mode":mode,"error_px_working":error,"inliers":int(inliers),
                                     **({"plane_translation_over_height":ground_translation} if measure_translation else {})}})
        times.append((process_time_ns()-start)/1e6)
        wall.append((perf_counter_ns()-elapsed)/1e6)
        progress.frames("geometry",index+1)
    if len(frames)<2:
        raise ValueError("Video or image sequence needs at least two frames")
    progress.tracking_finished()
    depth_constraint_shots = 0
    if use_smoothing:
        start,elapsed = process_time_ns(),perf_counter_ns()
        breaks = [0] + [i for i in range(1,len(frames)) if frames[i]["shot"]!=frames[i-1]["shot"]] + [len(frames)]
        for lo,hi in zip(breaks,breaks[1:]):
            if use_movie:
                depth_constraint_shots += constrain_movie_depth(frames[lo:hi],depth_evidence[lo:hi])
            stabilize(frames[lo:hi],k,np.array(target),fps,use_pose,use_movie)
        times[-1] += (process_time_ns()-start)/1e6
        wall[-1] += (perf_counter_ns()-elapsed)/1e6
    q = np.asarray([f["quaternion"] for f in frames])
    same_shot = np.diff([f["shot"] for f in frames])==0
    steps = 2*np.degrees(np.arccos(np.clip(np.abs(np.sum(q[:-1]*q[1:],axis=1)),0.,1.)))
    hf = np.diff(steps)[same_shot[:-1]&same_shot[1:]]
    return {"version":1,"fps":fps,
            "coordinate_system":"blender_z_up_camera_to_subject_root_quaternion_wxyz",
            "intrinsics":{**intrinsics,"width":size[0],"height":size[1]},
            "subject_height_m":subject_height,"frames":frames,
            "diagnostics":{"variant":variant,"latency_ms":float(np.mean(times)),
                           "wall_latency_ms":float(np.mean(wall)),
                           "working_width":target[0],"working_height":target[1],
                           "background_residual_px":float(np.median(reprojection)) if reprojection else None,
                           "background_coverage":len(reprojection)/len(frames),
                           "shots":shot+1,
                           **({"depth_constraint_shots":depth_constraint_shots} if use_movie else {}),
                           "rotation_high_frequency_deg2":float(np.mean(hf**2)) if len(hf) else None,
                           "pose_coverage":sum(f["subject"]["method"]=="pose" for f in frames)/len(frames),
                           "subject_coverage":np.mean([x["subject"]["observed"] for x in frames]).item()}}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    group = p.add_mutually_exclusive_group(required=True)
    group.add_argument("--images",type=Path)
    group.add_argument("--video",type=Path)
    p.add_argument("--intrinsics",type=Path)
    p.add_argument("--focal-mm",type=float,help="Known 35 mm equivalent focal length for video tracking")
    p.add_argument("--subject-height",type=float)
    p.add_argument("--out",type=Path,required=True)
    p.add_argument("--variant",choices=("baseline","ground","silhouette","smooth","axes","pose","axes-pose","movie","movie-generic","movie-dense",*PRECISION_VARIANTS))
    p.add_argument("--max-frames",type=int)
    p.add_argument("--progress",action="store_true",help="Emit workbench stage progress to stderr")
    args = p.parse_args()
    if args.focal_mm is not None:
        if not args.video or args.intrinsics or args.variant not in (None,"movie"):
            p.error("--focal-mm requires movie tracking with --video and no --intrinsics")
        if not 8 <= args.focal_mm <= 250:
            p.error("--focal-mm must be between 8 and 250")
    if args.progress:
        progress.enable(args.max_frames)
    if args.images:
        if not args.intrinsics:
            p.error("--images requires --intrinsics")
        images,k = image_reader(args.images),{}
    else:
        use_auto = args.intrinsics is None and args.variant in (None,"movie")
        images,k = movie_open(args.video,args.focal_mm) if use_auto else video_open(args.video)
    if args.intrinsics:
        k.update(json.loads(args.intrinsics.read_text()))
        k["estimated"] = False
    if args.max_frames is not None:
        if args.max_frames < 2:
            p.error("--max-frames must be at least two")
        images = islice(images,args.max_frames)
    result = track(images,k,args.variant or ("movie" if args.video and not args.intrinsics else DEFAULT_IMAGE_VARIANT),args.subject_height)
    args.out.parent.mkdir(parents=True,exist_ok=True)
    temporary = args.out.with_name(args.out.name+".part")
    temporary.write_text(json.dumps(result,ensure_ascii=False,allow_nan=False)+"\n")
    temporary.replace(args.out)
    progress.emit("temporal",100)
    print(json.dumps(result["diagnostics"],ensure_ascii=False))


if __name__ == "__main__":
    main()
