"""Interpolate weak observations and smooth metric rays and unit quaternions."""

import numpy as np


def median_window(values, radius):
    padded = np.pad(values,((radius,radius),(0,0)),mode="edge")
    stack = np.lib.stride_tricks.sliding_window_view(padded,2*radius+1,axis=0)
    return np.median(stack,axis=-1)


def gaussian(values, sigma):
    radius = max(1,round(3*sigma))
    weights = np.exp(-.5*(np.arange(-radius,radius+1)/sigma)**2)
    weights /= weights.sum()
    padded = np.pad(values,((radius,radius),(0,0)),mode="edge")
    return np.column_stack([np.convolve(x,weights,mode="valid") for x in padded.T])


def smooth_with_velocity(values, sigma, edge_frames):
    """Smooth a trajectory without implicitly stopping it at the shot boundaries."""
    step = np.diff(values, axis=0)
    first = np.median(step[:edge_frames], axis=0)
    last = np.median(step[-edge_frames:], axis=0)
    radius = max(1, round(3*sigma))
    time = np.arange(1, radius+1)[:, None]
    padded = np.vstack((values[:1]-time[::-1]*first, values, values[-1:]+time*last))
    return gaussian(padded, sigma)[radius:-radius]


def local_average(index, values, weights, count, sigma):
    """Accumulate Gaussian-weighted values and support from sparse observations."""
    radius = min(count-1, max(1, round(3*sigma)))
    kernel = np.exp(-.5*(np.arange(-radius, radius+1)/sigma)**2)
    sparse = np.zeros((values.shape[1]+1, count))
    sparse[:-1, index] = (values*weights[:, None]).T
    sparse[-1, index] = weights
    filtered = np.array([np.convolve(row, kernel, mode="full")[radius:radius+count] for row in sparse])
    return filtered[:-1].T, filtered[-1]


def adaptive_smooth(values, fps, velocity_scale, quiet=.17, active=.045):
    """Use a short symmetric window when the measured motion is coherent and fast."""
    fast = gaussian(values, max(.65, fps*active))
    slow = gaussian(values, max(1., fps*quiet))
    velocity = np.gradient(gaussian(values, max(1., fps*.08)), axis=0)*fps if len(values)>1 else values*0
    speed = np.linalg.norm(velocity/velocity_scale, axis=1, keepdims=True)
    weight = speed**2/(1+speed**2)
    return slow+(fast-slow)*weight


def constrain_movie_depth(frames, evidence):
    """Tie a shot's relative body scale changes to sparse metric measurements."""
    samples = [item if item is not None else (np.log(frame["subject"]["depth_m"]),.009,0.,.1)
               for frame,item in zip(frames,evidence)]
    observed, weight, step, edge = np.asarray(samples).T
    if np.count_nonzero(weight>.2)<3:
        return False
    depth = observed.copy()
    coupling = np.r_[0.,edge[1:],0.]
    upper = -edge[1:]
    difference = edge[1:]*step[1:]
    for _ in range(4):
        # Robust absolute measurements and relative log-scale constraints form
        # a tridiagonal system, solved in linear time in the shot length.
        unary = weight/np.maximum(1.,np.abs(depth-observed)/.19)
        diagonal = unary+coupling[:-1]+coupling[1:]
        rhs = unary*observed
        rhs[:-1] -= difference
        rhs[1:] += difference
        for i in range(1,len(depth)):
            multiplier = upper[i-1]/diagonal[i-1]
            diagonal[i] -= multiplier*upper[i-1]
            rhs[i] -= multiplier*rhs[i-1]
        depth[-1] = rhs[-1]/diagonal[-1]
        for i in range(len(depth)-2,-1,-1):
            depth[i] = (rhs[i]-upper[i]*depth[i+1])/diagonal[i]
    for frame,value in zip(frames,np.exp(depth)):
        frame["subject"]["depth_m"] = float(value)
    return True


def stabilize(frames, k, size, fps, use_heading=False, movie=False):
    t = np.arange(len(frames))
    ray = np.array([f["subject"]["anchor"] for f in frames])
    depth = np.log([f["subject"]["depth_m"] for f in frames])
    samples = np.c_[ray,depth]
    observed = np.array([f["subject"]["observed"] for f in frames])
    radius = max(2,round(.23*fps))
    center = median_window(samples,radius)
    delta = np.abs(samples-center)
    mad = median_window(delta,radius)
    valid = observed & np.all(delta<np.maximum(4*mad,[.021,.042,.13]),axis=1)
    if valid.sum()<max(2,.4*observed.sum()):
        valid = observed
    if valid.any():
        samples = np.column_stack([np.interp(t,t[valid],x[valid]) for x in samples.T])
    if movie:
        samples = adaptive_smooth(samples,fps,np.array([.22,.32,.72]))
    else:
        samples = gaussian(samples,max(1.,fps*.13))
    quats = np.array([f["quaternion"] for f in frames])
    quats = gaussian(quats,max(1.,fps*.088))
    quats /= np.linalg.norm(quats,axis=1)[:,None]
    if use_heading:
        heading = np.array([f["subject"]["heading_rad"] if f["subject"]["heading_rad"] is not None
                            else np.nan for f in frames])
        mask = np.isfinite(heading)
        if mask.sum()>=max(4,len(frames)*.055):
            yaw_samples = np.unwrap(heading[mask])
            robust = median_window(yaw_samples[:,None],2).ravel()
            good = np.abs(robust-yaw_samples)<.7
            if good.sum()>=4:
                yaw = np.interp(t,t[mask][good],yaw_samples[good])
                if movie:
                    yaw = adaptive_smooth(yaw[:,None],fps,.74,quiet=.20).ravel()
                else:
                    yaw = gaussian(yaw[:,None],max(1.,fps*.25)).ravel()
                d = -yaw/2
                w,x,y,z = quats.T
                c,s = np.cos(d),np.sin(d)
                quats = np.column_stack((c*w-s*z,c*x-s*y,c*y+s*x,c*z+s*w))
    axes = np.c_[(samples[:,:2]*size-k[:2,2])/k.diagonal()[:2],np.ones(len(samples))]
    axes *= np.exp(samples[:,2,None])
    axes[:,1:] *= -1
    xyz = axes + 2*np.cross(quats[:,1:],np.cross(quats[:,1:],axes) + quats[:,:1]*axes)
    for i,f in enumerate(frames):
        f["position"] = (-xyz[i]).tolist()
        f["quaternion"] = quats[i].tolist()
        f["subject"]["anchor"] = samples[i,:2].tolist()
        f["subject"]["depth_m"] = float(np.exp(samples[i,2]))
