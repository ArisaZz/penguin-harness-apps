"""Validate a trajectory file before handing it to Blender."""

import argparse
import json
import math
from pathlib import Path


def verify(path):
    data = json.loads(Path(path).read_text())
    if data.get("coordinate_system")!="blender_z_up_camera_to_subject_root_quaternion_wxyz":
        raise ValueError("Unexpected coordinate system")
    fps = data["fps"]
    frames = data["frames"]
    if not isinstance(fps,(int,float)) or not math.isfinite(fps) or fps<=0 or len(frames)<2:
        raise ValueError("Missing frame rate or poses")
    for i,f in enumerate(frames):
        p,q = f["position"],f["quaternion"]
        if (f["frame"]!=i or not math.isclose(f["t"],i/fps,abs_tol=1e-6) or
                len(p)!=3 or len(q)!=4 or not all(math.isfinite(v) for v in (*p,*q)) or
                not math.isclose(sum(v*v for v in q),1,abs_tol=1e-4)):
            raise ValueError(f"Invalid pose at frame {i}")
    world = data.get("world")
    world_status = "unobservable"
    if world is not None:
        if (world["coordinate_system"] != "blender_z_up_camera_to_world_quaternion_wxyz"
                or world["unit"] != "m"):
            raise ValueError("Unexpected world coordinate system")
        arrays = [world[key] for key in ("camera_positions", "camera_quaternions", "subject_positions")]
        available = any(value is not None for value in arrays)
        world_status = "observable" if available else "unobservable"
        if world.get("status", world_status) != world_status:
            raise ValueError("World status contradicts the available paths")
        if available:
            anchor = world["frame0_anchor"]["frame"]
            if not isinstance(anchor, int) or not 0 <= anchor < len(frames):
                raise ValueError("Invalid world anchor frame")
            for vectors, dimensions in zip(arrays, (3, 4, 3)):
                if vectors is None or len(vectors) != len(frames) or any(
                    len(v) != dimensions or not all(math.isfinite(x) for x in v)
                    or dimensions == 4 and not math.isclose(sum(x*x for x in v), 1, abs_tol=1e-4)
                    for v in vectors
                ):
                    raise ValueError("Invalid world path")
            if math.hypot(*arrays[2][anchor]) > 1e-5:
                raise ValueError("World anchor is not at the origin")
        scale = world["scale_s"]
        if scale is not None and (not math.isfinite(scale) or scale <= 0 or arrays[0] is None):
            raise ValueError("Invalid world scale")
    d = data["diagnostics"]
    summary = {**d, "frames":len(frames), "fps":fps,"intrinsics":data["intrinsics"],
               "duration_s":len(frames)/fps, "world_status":world_status}
    return summary


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("trajectory",type=Path)
    p.add_argument("--summary",type=Path)
    a = p.parse_args()
    result = json.dumps(verify(a.trajectory),ensure_ascii=False,allow_nan=False)+"\n"
    if a.summary:
        a.summary.write_text(result)
    print(result,end="")


if __name__=="__main__":
    main()
