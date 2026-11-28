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
                or world["unit"] not in ("m", "relative")):
            raise ValueError("Unexpected world coordinate system")
        arrays = [world[key] for key in ("camera_positions", "camera_quaternions", "subject_positions")]
        available = arrays[0] is not None
        if (arrays[1] is not None) != available or not available and arrays[2] is not None:
            raise ValueError("World camera and subject paths are inconsistent")
        world_status = "observable" if available else "unobservable"
        if world.get("status", world_status) != world_status:
            raise ValueError("World status contradicts the available paths")
        if available:
            anchor = world["frame0_anchor"]["frame"]
            if not isinstance(anchor, int) or not 0 <= anchor < len(frames):
                raise ValueError("Invalid world anchor frame")
            partial = world["unit"] == "relative"
            if len(arrays[0]) != len(frames) or len(arrays[1]) != len(frames):
                raise ValueError("Incomplete camera arrays")
            if any((p is None) != (q is None) for p,q in zip(arrays[0],arrays[1])):
                raise ValueError("World poses have mismatched gaps")
            if partial and [p is not None for p in arrays[0]] != world.get("camera_valid"):
                raise ValueError("Relative path does not match its coverage mask")
            for vectors, dimensions in zip(arrays, (3, 4, 3)):
                if vectors is None:
                    continue
                if len(vectors) != len(frames) or any(
                    v is None or len(v) != dimensions or not all(math.isfinite(x) for x in v)
                    or dimensions == 4 and not math.isclose(sum(x*x for x in v), 1, abs_tol=1e-4)
                    for v in vectors if v is not None or not partial
                ):
                    raise ValueError("Invalid world path")
            anchor_array = arrays[2] if world["frame0_anchor"].get("origin") == "subject_pelvis" else arrays[0]
            if anchor_array is None or anchor_array[anchor] is None or math.hypot(*anchor_array[anchor]) > 1e-5:
                raise ValueError("World anchor is not at the origin")
        scale = world["scale_s"]
        if scale is not None and (not math.isfinite(scale) or scale <= 0 or arrays[0] is None):
            raise ValueError("Invalid world scale")
    d = data["diagnostics"]
    summary = {**d, "frames":len(frames), "fps":fps,"intrinsics":data["intrinsics"],
               "duration_s":len(frames)/fps, "world_status":world_status, "world_unit":world.get("unit") if world else None}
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
