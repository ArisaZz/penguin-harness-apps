"""Calibrate a shared square-floor lattice from disconnected cells."""

import cv2
import numpy as np

from foreground import background_mask, foreground_box

SQUARE = np.array([[0.,0.],[1.,0.],[1.,1.],[0.,1.]],np.float32)


def collect_cells(image):
    gray=cv2.cvtColor(image,cv2.COLOR_BGR2GRAY)
    h,w=gray.shape
    allowed=np.full_like(gray,255)
    allowed[:round(.48*h)]=0
    allowed[-4:]=0
    allowed[:,:5]=allowed[:,-5:]=0
    box=foreground_box(image,True)
    if box is not None:
        allowed &= background_mask(gray,box)
    samples=gray[allowed>0]
    if not len(samples):
        return []
    kernel=cv2.getStructuringElement(cv2.MORPH_CROSS,(3,3))
    cells,centers=[],[]
    for level in np.unique(np.percentile(samples,[14,26,42,54,69,81]).astype(int)):
        for white in (True,False):
            binary=(gray>level if white else gray<=level).astype(np.uint8)*255
            field=cv2.erode(binary & allowed,kernel)
            contours,_=cv2.findContours(field,cv2.RETR_LIST,cv2.CHAIN_APPROX_SIMPLE)
            for contour in contours:
                pixels=cv2.contourArea(contour)
                if not .00032*w*h<pixels<.13*w*h:
                    continue
                edge=cv2.approxPolyDP(contour,.022*cv2.arcLength(contour,True),True)
                if len(edge)!=4 or not cv2.isContourConvex(edge):
                    continue
                xy=edge[:,0].astype(np.float32)
                length=np.linalg.norm(xy-np.roll(xy,1,axis=0),axis=1).min()
                if length<7.5:
                    continue
                center=xy.mean(axis=0)
                if any(np.linalg.norm(center-other)<3.6 for other in centers):
                    continue
                radius=int(np.clip(.23*length,3,6))
                cv2.cornerSubPix(gray,xy,(radius,radius),(-1,-1),
                                 (cv2.TERM_CRITERIA_COUNT|cv2.TERM_CRITERIA_EPS,20,.018))
                if not cv2.isContourConvex(xy):
                    continue
                diagonal=xy-center
                first=diagonal+np.roll(xy,1,axis=0)-xy
                second=diagonal+np.roll(xy,-1,axis=0)-xy
                directions=np.stack((diagonal,first,second),axis=1)
                directions/=np.maximum(1e-6,np.linalg.norm(directions,axis=2,keepdims=True))
                sample=xy[:,None]+min(4.,.23*length)*directions
                mask=np.rint(sample).astype(int).clip([0,0],[w-1,h-1])
                if not allowed[mask[:,:,1],mask[:,:,0]].all():
                    continue
                level_at=cv2.remap(gray,sample[:,:,0],sample[:,:,1],cv2.INTER_LINEAR).astype(float)
                deltas=(level_at[:,0:1]-level_at[:,1:])*(1 if white else -1)
                if (deltas.min(axis=1)>7).sum()<3 or np.median(deltas)<12:
                    continue
                cells.append(xy)
                centers.append(center)
    return np.asarray(cells,dtype=np.float32)


def grid_links(h, cells, tolerance):
    flat=cells.reshape(-1,1,2)
    vertices=cv2.perspectiveTransform(flat,np.linalg.inv(h)).reshape(-1,4,2)
    ij=np.rint(vertices)
    spill=np.linalg.norm(vertices-ij,axis=2).max(axis=1)
    edge=ij-np.roll(ij,1,axis=1)
    unit_edges=(np.abs(edge).sum(axis=2)==1).all(axis=1)
    extent=(np.ptp(ij,axis=1)==1).all(axis=1)
    ok=(spill<tolerance)&unit_edges&extent
    return ij[ok].reshape(-1,2),cells[ok].reshape(-1,2),ok.sum()


def best_lattice(cells, shape):
    if len(cells)<3:
        return None
    h,w=shape[:2]
    edge=np.linalg.norm(cells-np.roll(cells,1,axis=1),axis=2)
    ranking=np.argsort(edge.min(axis=1))[::-1][:18]
    best=None
    for idx in ranking:
        proj=cv2.getPerspectiveTransform(SQUARE,cells[idx])
        try:
            for tolerance in (.30,.19):
                a,b,n=grid_links(proj,cells,tolerance)
                if n<3 or len(np.unique(a,axis=0))<9:
                    break
                refined,inliers=cv2.findHomography(a,b,cv2.RANSAC,1.25,maxIters=60,confidence=.985)
                if refined is None:
                    break
                proj=refined
            else:
                use=inliers.ravel()>0
                a,b=a[use],b[use]
                if len(a)<11 or len(np.unique(a,axis=0))<9:
                    continue
                if np.ptp(b[:,0])<.19*w or np.ptp(b[:,1])<.09*h:
                    continue
                if (np.ptp(a,axis=0)<2).any():
                    continue
                error=np.linalg.norm(cv2.perspectiveTransform(a[:,None],proj)[:,0]-b,axis=1)
                cost=(len(np.unique(a,axis=0)),int(n),-float(np.mean(error)))
                if best is None or cost>best[0]:
                    best=cost,proj,float(np.quantile(error,.8))
        except (cv2.error,np.linalg.LinAlgError):
            continue
    return best


def focal_estimate(projection, center, width):
    centered=np.array([[1/width,0,-center[0]/width],[0,1/width,-center[1]/width],[0,0,1]])@projection
    a,b=centered[:,:2].T
    scale=max(np.linalg.norm(a[:2]),np.linalg.norm(b[:2]))
    if scale<1e-8:
        return None
    a,b=a/scale,b/scale
    equal=np.array([a[:2]@b[:2],.5*(a[:2]@a[:2]-b[:2]@b[:2])])
    direction=-np.array([a[2]*b[2],.5*(a[2]**2-b[2]**2)])
    leverage=np.linalg.norm(direction)
    if leverage<.017:
        return None
    focal2=equal@direction/leverage**2
    if not .56**2<focal2<2.65**2:
        return None
    residual=np.linalg.norm(equal-focal2*direction)
    if residual>.065:
        return None
    return float(36*np.sqrt(focal2)),float(leverage),float(residual)


def floor_normal(projection, k):
    calibrated=np.linalg.solve(k,projection)
    a,b,t=calibrated.T
    lengths=np.linalg.norm([a,b],axis=1)
    if not .89<lengths[0]/lengths[1]<1.12 or abs(a@b)/np.prod(lengths)>.095:
        return None
    vertical=np.cross(a,b)
    vertical/=np.linalg.norm(vertical)
    if vertical[1]>0:
        vertical=-vertical
    if vertical[1]>-.46:
        return None
    distance=abs(float(vertical@t))/lengths.mean()
    return vertical,distance


def consensus(rows):
    usable=[row for row in rows if row["focal"] is not None and row["p80_px"]<1.05]
    if len(usable)<3:
        return None,0
    f=np.array([row["focal"][0] for row in usable])
    distance=np.abs(np.log(f[:,None]/f[None]))
    center=np.argmax((distance<.12).sum(axis=1))
    agree=distance[center]<.12
    if agree.sum()<max(3,.67*len(f)):
        return None,int(agree.sum())
    return float(np.median(f[agree])),int(agree.sum())
