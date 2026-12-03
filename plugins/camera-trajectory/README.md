# Camera Trajectory

[简体中文](README.zh.md)

Track a single Blender-rendered subject from video or from a PNG sequence with known intrinsics on a local CPU. The workbench also replays saved video and PNG jobs and exports their animation.

## Ground-assisted pelvis tracking (0.8.4)

During a side-follow shot, the solver compares the projected pelvis with hips detected in both the image and its mirror. A persistent offset triggers a position correction from visible hips. Repeated shoulder and hip observations can also restore the anatomical heading estimate. Interpolated hip positions are marked as predicted.

When the full-image estimate misses a person crossing the frame, the solver checks movement against an aligned background and measures the shoulders and hips in the original and mirrored images. It requires a continuous subject track and labels poses between measurements as predicted. A torso heading also needs support at a separate instant. Missing headings follow the measured camera rotation and the nearest supported body orientations.

New jobs open in the pelvis-relative view and export the per-frame poses in `frames`. Background rotation stabilizes the subject observations across frames. When a registered floor and two stationary soles establish metric scale, projected floor points guide a fresh torso measurement. The fitted hip and signed body heading refine the pelvis-relative poses. The scene trajectory remains available in `world`, with a relative scale when metric registration is unavailable. Run the same clip with `--fusion off`, `--fusion background` and `--fusion ground` to compare the stages. [Validation results](docs/standing-ground.zh.md)

## Install

Run `npm ci` and `npm run build:desks` from the repository root, then register the package with `penguin plugin install /absolute/path/to/package`. Enable Camera Trajectory in the host plugin library.

Version 0.7.12 learns a signed pelvis azimuth from the existing head, hip and foot features. The anatomical solver checks the agreement of successive body observations and applies a stationary-pose constraint when image changes are confined to the head. Sustained occlusion uses the previous sequence decoder. The output records `diagnostics.part_heading_enabled` and per-frame `stationary_root_weight` when a hold is applied.

## Track a video

When a tracked person crosses the frame, version 0.7.5 uses full-image hip observations to recover the pelvis ray. It checks torso texture across frames before correcting the relative rotation. Frames between detections are marked as predicted. Since 0.7.6 the heading detector follows the same tracked hips in the original and mirrored views and uses the observed pelvis ray when fitting camera azimuth.

Since 0.7.4 the default solver reconstructs the hip line from hip pixels, torso scale and relative landmark depths in the original and mirrored views. Consistent nearby observations constrain the pelvis vertical to be perpendicular to that line while preserving the estimated tilt about it. Each frame records the constraint weight in `anatomical_tilt_weight`. At zero weight the earlier tilt estimate carries through. Z measures displacement along the pelvis vertical.

Select an MP4, MOV or WebM under **New tracking job** and click **Track camera**. For better metric accuracy, supply intrinsics for the original upright display dimensions. With video alone the workbench assumes square pixels, a centered principal point and a 60° field of view along the longer edge. The output records this with `intrinsics.estimated`. FFmpeg and ffprobe must be on the server PATH. Video is resampled on its presentation timeline to 25 fps, with up to 640 pixels on the long edge. Limits are one shot, 120 seconds, 1 GiB uploaded and 1 GiB of extracted PNGs per job.

## Track a PNG sequence

Install `tools/requirements.txt` in a Python 3.11 environment and set `PENGUIN_CAMERA_PYTHON` to its interpreter before starting the server. In **New tracking job**, choose **PNG sequence** and select all frames from one shot and the calibration JSON. Use numerically ordered filenames. Failed or cancelled jobs can reuse their uploaded input.

A calibration file contains `width`, `height`, `fx`, `fy`, `cx`, `cy` in pixels, and optional `fps` (default 25). Run from the plugin directory:

```bash
python tools/pelvis_solver.py --images /data/shot/images \
  --intrinsics /data/shot/intrinsics.json --out output/trajectory.json
```

Each frame contains the camera center in meters and a unit quaternion in wxyz order in the moving pelvis frame. At rest +X points to the subject’s left, −Y forward and +Z upward. The camera looks along its own −Z. Scale uses a fixed 1.65 m anthropometric prior. The default solver `anatomical` estimates signed azimuth from hips, shoulders and the camera ray. It checks the same person in the original and mirrored image and fits repeated observations over time. Each frame records mirror agreement (`anatomical_heading_observed`), local support (`anatomical_heading_weight`) and the signed adjustment after the head stage (`anatomical_heading_adjustment_deg`). Short gaps can use nearby measurements. Long gaps lose anatomical support. Select `--variant headvote` to reproduce 0.7.1. It estimates pelvis tilt from calibrated images and uses visible poses around an occlusion. Each frame includes an occlusion score and a flag for interpolated occlusion recovery. The per-frame recovery status and anchor interval identify interpolated or unbracketed estimates. The output includes the image support for the head-based estimate and its signed adjustment in degrees. Select `--variant arcs` for 0.5.1, `--variant anchors` for 0.5.0, `--variant motion` for 0.4.0 or `--variant detail` for 0.3.0. See the [offline Docker example](README.zh.md) and [0.6.0 paired results after occlusion](docs/pelvis-reacquire.zh.md).

## Review and export

Select a job under **History**. Use the world view for saved background-referenced poses and the subject-relative view for poses in the moving pelvis frame. Relative-scale world coordinates use the units recorded by the job. Space plays or pauses, arrow keys step frames, and R resets the view.

Download the trajectory JSON and the Blender script together, or build a world-space or subject-relative `.blend` in the workbench. Blender export uses `PENGUIN_CAMERA_BLENDER` or the server's Blender executable. The exporter supports Blender 4.2 LTS, 4.5 LTS and 5.3. JSON and script downloads are also available on hosts without Blender.

To validate an existing result and export it from the command line:

```bash
python3 tools/verify_trajectory.py /path/to/trajectory.json
blender -b --python-exit-code 1 -P tools/blender_export.py -- \
  --mode world --trajectory /path/to/trajectory.json --blend /path/to/camera-world.blend
```

Use `--mode subject` to export the pelvis-relative animation. Historical evaluation results are available in the [reference audit](docs/reference-audit.md).
