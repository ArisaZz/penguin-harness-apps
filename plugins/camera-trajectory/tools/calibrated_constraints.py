"""Use observed floor geometry to constrain a calibrated proxy trajectory."""

import cv2
import numpy as np

from lattice_calibration import best_lattice, collect_cells, floor_normal
from temporal import gaussian


def measure_floor(image, k):
    h, w = image.shape[:2]
    size = min(640,w), round(h*min(1.,640/w))
    thumb = cv2.resize(image,size,interpolation=cv2.INTER_AREA)
    model = best_lattice(collect_cells(thumb),thumb.shape)
    if model is None or model[2]>1.08:
        return None
    projection = np.diag([size[0]/w,size[1]/h,1.]) @ k
    floor = floor_normal(model[1],projection)
    if floor is None:
        return None
    up,height = floor
    direction = np.linalg.solve(projection,model[1])[:,0]
    direction /= np.linalg.norm(direction)
    flip = np.array([1.,-1.,-1.])
    return up*flip, height, direction*flip


def supported_interpolation(index, values, count, fps):
    clock = np.arange(count)
    distance = np.min(abs(clock[:,None]-index),axis=1)
    weight = np.clip(1-distance/(.73*fps),0,1)
    interp = np.column_stack([np.interp(clock,index,value) for value in values.T])
    return gaussian(interp*weight[:,None],max(1.,.13*fps))


def refine_floor(positions, attitudes, landmarks, observed, samples, size, fps, stationary):
    if len(samples)<4:
        return positions,attitudes,0,0
    n = len(positions)
    index = np.array([i for i,_ in samples])
    gravity, height, direction = (np.asarray(col) for col in zip(*(row for _,row in samples),strict=True))
    up = np.einsum("nij,nj->ni",attitudes[index],gravity)
    axis = np.cross(up,np.array([0.,0.,1.]))
    sine = np.linalg.norm(axis,axis=1)
    deviation = np.arctan2(sine,up[:,2])
    flags = deviation<.35
    if flags.sum()<max(4,.65*len(index)):
        return positions,attitudes,0,0
    index,axis,sine,deviation,height,direction = (v[flags] for v in (index,axis,sine,deviation,height,direction))
    vector = axis*(deviation/np.maximum(sine,1e-7))[:,None]
    local = supported_interpolation(index,vector,n,fps)
    attitudes = np.array([cv2.Rodrigues(.91*step)[0]@r for step,r in zip(local,attitudes,strict=True)])
    gravity_frames = int(np.count_nonzero(np.linalg.norm(local,axis=1)>.015))
    # The lattice directions are only identifiable modulo a quarter turn.
    # Keep the slow variation in their estimated pelvis-relative direction.
    if len(index)>=6 and index[-1]-index[0]>.5*n:
        direction = np.einsum("nij,nj->ni",attitudes[index],direction)
        angle = np.arctan2(direction[:,1],direction[:,0])
        votes = np.exp(4j*angle)
        offset = np.angle(votes*np.exp(-1j*np.angle(votes.mean())))/4
        if np.quantile(abs(offset),.8)<.30:
            curve = np.interp(np.arange(n),index,offset)
            target = gaussian(curve[:,None],max(2.,.66*fps)).ravel()
            yaw = supported_interpolation(index,(target[index]-offset)[:,None],n,fps).ravel()
            c,s = np.cos(.88*yaw),np.sin(.88*yaw)
            right = np.c_[c,s,np.zeros(n)]
            up = np.c_[-s,c,np.zeros(n)]
            roll = np.stack((right,up,np.broadcast_to([0.,0.,1.],right.shape)),axis=2)
            attitudes = roll@attitudes
            positions = np.einsum("nij,nj->ni",roll,positions)
    scaled = 0
    if not stationary:
        positions,scaled = refine_height(positions,attitudes,landmarks,observed,index,height,size,fps)
    return positions,attitudes,gravity_frames,scaled


def refine_height(positions, attitudes, landmarks, observed, index, tile_height, size, fps):
    root_height = .89*size
    prior = positions[index,2]+root_height
    scale = prior/np.maximum(.05,tile_height)
    use = (prior>.17)&(tile_height>.38)
    if use.sum()<4:
        return positions,0
    typical = float(np.median(scale[use]))
    if not .12<typical<.77:
        return positions,0
    good = use & (abs(scale-typical)<.27*typical)
    count = 0
    physical = tile_height*typical
    if good.sum()>=4 and np.ptp(physical[good])>.21:
        offset = physical-prior
        sensible = abs(offset)<.40
        if sensible.sum()>=4:
            adjust = supported_interpolation(index[sensible],offset[sensible,None],len(positions),fps).ravel()
            positions[:,2] += .70*adjust
            count = int(np.count_nonzero(abs(adjust)>.025))
    pelvis = landmarks[index,0]
    optical = np.c_[pelvis[:,0],-pelvis[:,1],-np.ones(len(pelvis))]
    ray = np.einsum("nij,nj->ni",attitudes[index],optical)
    depth = -(physical-root_height)/np.where(abs(ray[:,2])>.15,ray[:,2],1.)
    shift = -depth[:,None]*ray-positions[index]
    valid = use & observed[index] & (depth>.60)&(depth<8.)&(abs(ray[:,2])>.17)
    valid &= np.linalg.norm(shift,axis=1)<.72
    if valid.sum()>=5:
        correction = supported_interpolation(index[valid],shift[valid],len(positions),fps)
        positions += .66*correction
        count = int(np.count_nonzero(np.linalg.norm(correction,axis=1)>.025))
    return positions,count


def fixed_center(data, positions, relative, world, quaternion):
    """Use a constant center only when both background and pelvis support it."""
    frames = data["frames"]
    k = data["intrinsics"]
    shown = np.asarray([frame["subject"]["observed"] for frame in frames])
    if shown.mean()<.75:
        return None
    size = np.array([k["width"],k["height"]])
    focal = np.array([k["fx"],k["fy"]])
    center = np.array([k["cx"],k["cy"]])
    anchor = np.array([frame["subject"]["landmark_anchor"] for frame in frames])
    pixels = (anchor*size-center)/focal
    optical = np.c_[pixels[:,0],-pixels[:,1],-np.ones(len(frames))]
    rays = np.einsum("nij,nj->ni",world,optical)
    rays /= np.linalg.norm(rays,axis=1,keepdims=True)
    spread = np.linalg.norm(rays[shown]-np.median(rays[shown],axis=0),axis=1)
    distance = np.linalg.norm(positions[shown],axis=1)
    if np.quantile(spread,.85)>.052 or np.ptp(np.quantile(distance,[.15,.85]))>.42:
        return None
    offset = relative @ world.transpose(0,2,1)
    u,_,v = np.linalg.svd(np.median(offset[shown],axis=0))
    u[:,-1] *= np.linalg.det(u@v)
    target = (u@v) @ world
    difference = target @ relative.transpose(0,2,1)
    vectors = np.array([cv2.Rodrigues(m)[0].ravel() for m in difference])
    if np.quantile(np.linalg.norm(vectors[shown],axis=1),.8)>.25:
        return None
    rotations = np.array([cv2.Rodrigues(.92*delta)[0]@r for delta,r in zip(vectors,relative,strict=True)])
    fixed = np.broadcast_to(np.median(positions[shown],axis=0),positions.shape).copy()
    pelvis = -np.einsum("nji,nj->ni",rotations,fixed)
    depth = np.maximum(-pelvis[:,2],.25)
    points = (pelvis[:,:2]*np.array([1.,-1.])/depth[:,None]*focal+center)/size
    previous = None
    for frame,position,orientation,uv,z in zip(frames,fixed,rotations,points,depth,strict=True):
        q = quaternion(orientation)
        if previous is not None and q@previous<0:
            q = -q
        frame.update(position=position.tolist(),quaternion=q.tolist())
        frame["subject"].update(anchor=uv.tolist(),depth_m=float(z))
        previous = q
    return fixed,rotations,pelvis
