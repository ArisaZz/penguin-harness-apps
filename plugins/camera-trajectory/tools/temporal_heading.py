"""Refine subject-relative yaw from a short history of independent image observations."""

import numpy as np

from calibrated_joints import yaw_matrices
from face_heading import CV_AXES, NOSE_OFFSET_M, nose_direction
from subject_pose import load_network, sigmoid
from temporal import local_average


def heading_features(data, p, r, faces, parts):
    """Build the fixed inputs and reflection signs shared with model fitting."""
    frames = np.arange(len(p))
    scale = data["subject_height_m"]/1.65
    sensor = -np.einsum("ni,nij->nj",p,r)/scale
    depth = np.maximum(.25,-sensor[:,2])
    target = np.asarray([frame["subject"]["aim_target"] for frame in data["frames"]])/scale
    seen = np.asarray([frame["subject"]["observed"] for frame in data["frames"]])
    conf = np.asarray([frame["subject"].get("confidence",1.) for frame in data["frames"]])
    turn = np.arctan2(r[:,1,0],r[:,0,0])
    columns = [np.sin(turn),np.cos(turn),r[:,2,2],r[:,2,0],
               np.log(depth/4),sensor[:,0]/depth,sensor[:,1]/depth,seen,conf,*target.T]
    symmetries = [-1,1,1,-1,1,-1,1,1,1,-1,1,1]

    def interpolate(rows, values, parity):
        columns.extend(np.interp(frames,rows,col) for col in values)
        symmetries.extend(parity)

    def heading(direction, indices):
        direction=direction/np.maximum(.01,np.linalg.norm(direction,axis=1,keepdims=True))
        act=np.einsum('nij,nj->ni',r[indices],direction*CV_AXES)
        theta=-np.arctan2(act[:,0],-act[:,1])
        return np.sin(theta),np.cos(theta)

    a=np.asarray(faces)
    i=a[:,0].astype(int)
    face_depth=np.exp(a[:,10])
    estimated=a[:,13:16].copy()
    nose,miss=nose_direction(face_depth[:,None]*a[:,4:7],a[:,7:10],NOSE_OFFSET_M)
    interpolate(i,(*heading(estimated,i),*heading(nose,i),sigmoid(a[:,11]),sigmoid(a[:,12]),
                   np.minimum(3.,miss/NOSE_OFFSET_M)/2,np.log(face_depth/depth[i])),
                (-1,1,-1,1,1,1,1,1))

    a=np.asarray(parts)
    j=a[:,0].astype(int)
    proposed_depth=4*np.exp(a[:,11]+a[:,6])
    pelvis_xy=a[:,9:11]+a[:,4:6]/4
    disagreement=pelvis_xy-sensor[j,:2]/depth[j,None]*[1.,-1.]
    interpolate(j,(*heading(a[:,1:4],j),sigmoid(a[:,7]),sigmoid(a[:,8]),
                   np.log(proposed_depth/depth[j]),*disagreement.T),
                (-1,1,1,1,1,-1,1))
    return np.asarray(columns,dtype=np.float32),np.asarray(symmetries,dtype=np.float32)


def motion_support(data, rotation):
    aim=np.asarray([frame["subject"]["aim_target"] for frame in data["frames"]])*1.65/data["subject_height_m"]
    deformation=np.quantile(np.linalg.norm(aim-np.median(aim,axis=0),axis=1),.8)
    pitch=np.std(rotation[:,2,2])
    return np.clip((pitch-.16)/.066,0,1)*np.clip((deformation-.11)/.045,0,1)


def supported_heading(data, r, faces, parts, prior, support):
    face=np.asarray(faces)
    part=np.asarray(parts)
    i=face[:,0].astype(int)
    j=part[:,0].astype(int)
    if not np.array_equal(i,j):
        return support*prior
    frame_conf=np.asarray([frame['subject']['observed'] for frame in data['frames']])[i]
    seed=np.arctan2(r[:,1,0],r[:,0,0])
    front=np.einsum('nij,naj->nai',r[i],np.stack((face[:,13:16],part[:,1:4]),axis=1)*CV_AXES)
    relative=-np.arctan2(front[:,:,0],-front[:,:,1])
    angles=seed[i,None]+relative
    fa=sigmoid(face[:,11])*(.30+.70*sigmoid(face[:,12]))
    pa=sigmoid(part[:,7])*sigmoid(part[:,8])
    near=np.maximum(.03,np.cos(relative[:,0]-relative[:,1]))
    face_strength=fa*frame_conf
    body_strength=pa*frame_conf*near
    heading=np.stack((np.cos(angles),np.sin(angles)),axis=-1)
    distance=np.maximum(1e-7,face_strength+body_strength)
    proposal=(face_strength[:,None]*heading[:,0]+body_strength[:,None]*heading[:,1])/distance[:,None]
    fused,weight=local_average(i,proposal,distance,len(r),.14*data["fps"])
    implied=np.arctan2(fused[:,1],fused[:,0])-seed
    implied=np.arctan2(np.sin(implied),np.cos(implied))
    continuity=np.linalg.norm(fused,axis=1)/np.maximum(.01,weight)
    corroboration=np.clip((continuity-.86)/.12,0,1)*np.clip(weight/1.65,0,1)
    magnitude=np.clip((abs(implied)-.14)/.24,0,1)
    direct=.88*corroboration*magnitude
    return support*((1-direct)*prior+direct*implied)



def refine_sequence_heading(data, position, rotation, faces, parts, model):
    if len(faces)<6 or len(parts)<6:
        return position, rotation, 0, model
    support = motion_support(data, rotation)
    if support<=0:
        return position, rotation, 0, model

    features, _ = heading_features(data, position, rotation, faces, parts)
    fps = data["fps"]
    n = len(position)
    frames = np.arange(n)
    # The training windows use 25 Hz. Evaluate at the same temporal spacing for
    # material imported at other frame rates, then restore the original frame grid.
    if abs(fps-25.)>.05:
        indices = np.linspace(0., n-1, max(1, round((n-1)*25/fps))+1)
        features = np.asarray([np.interp(indices, frames, row) for row in features], dtype=np.float32)
    else:
        indices = frames
    if model is None:
        model, _ = load_network("calibrated-temporal-heading.onnx")
    model.setInput(features[None, :, None, :])
    predicted = model.forward().ravel()
    if len(predicted)!=len(indices) or not np.isfinite(predicted).all():
        return position, rotation, 0, model
    prior = np.interp(frames, indices, predicted)
    offset = supported_heading(data, rotation, faces, parts, prior, support)
    center = np.einsum("nij,nj->ni", yaw_matrices(.93*offset), position)
    attitude = yaw_matrices(offset)@rotation
    return center, attitude, int(np.count_nonzero(abs(offset)>.013)), model
