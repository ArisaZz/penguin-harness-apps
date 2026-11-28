# Camera Trajectory

[简体中文](README.zh.md)

Recover an animated world-space camera and subject path from a monocular video or a calibrated PNG sequence. The workbench runs OpenCV and the bundled weights locally. The latest stable Blender 5.3 release is the default and the acceptance-test version. Blender 4.2 and 4.5 LTS are also supported.

## Install and run

1. Extract the plugin tarball or run `npm ci` and `npm run build:desks` in this repository. Install the resulting package directory with `penguin plugin install /absolute/path/to/package`. Enable Camera Trajectory from the host plugin library to add its App Center shortcut.
2. Open the workbench in App Center and review **Environment check**. The server uses `PENGUIN_CAMERA_PYTHON` when set. Otherwise it checks `python` first on Windows and `python3` first elsewhere. Python 3.10 or newer is supported. If `numpy` or `cv2` is missing, or OpenCV is older than 4.10, select **Set up environment** once. The server creates a project virtual environment, prefers `uv` when available, and activates the interpreter after verifying both imports. Internet access is used during dependency installation. Local tracking runs offline.
3. To download `.blend` files, install Blender 5.3 on the server. The service looks for `blender-5.3` on `PATH`, then `blender`. On Windows it checks the standard Blender 5.3, 4.5 and 4.2 Program Files locations before `PATH`. Set `PENGUIN_CAMERA_BLENDER` to the absolute path of the executable to override discovery, and restart the service after changing its environment. Select **Check again** once Blender is available. To use Blender 4.2 or 4.5 LTS, export from the same trajectory JSON with that version.

Open Camera Trajectory in App Center and choose a video or a PNG sequence. MP4, MOV and WebM files can be up to 48 MiB. For a PNG sequence, provide `intrinsics.json` and choose calibrated dynamic rotation, the legacy calibrated comparison, or movie tracking. Frames are ordered by filename, and the sequence can be up to 1 GiB. Either input can contain up to 3,000 frames. Set the estimated subject height and select Build .blend if needed. **Track video** runs locally and works offline. The workbench has no model-service dependency. Inference uses CPU-only OpenCV DNN and bundled weights.

Review the video or use the sequence scrubber, then compare the world and pelvis paths and check the diagnostics after tracking. Download the generated `.blend`, or save the JSON and Blender script side by side and run the script in Blender’s Scripting workspace.

**Optimization history** shows a chronological capability index out of 100. The weights are accuracy 45%, world tracking 20%, robustness 20% and efficiency 15%. Gains are retained only with comparable evidence. The original metrics and rejected trials are available in the point details. Dotted product milestones carry no weight. [Round data](docs/evolution.json)

### Get started

Try the bundled synthetic orbit from the empty state. It runs locally and opens the 3D view with a JSON download. Failures show the local stage, process exit code when available, and a short error excerpt. [Sample layout](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-sample-layout.png) Drop a video, or PNG frames and intrinsics, into the upload area to see file details. Reopen the three-step guide from the header. Local jobs show decoding, foreground, geometry and temporal progress, plus export when requested. Cancel a running local job in the workbench. Open the 3D legend for the frustum and path. Use Space to play or pause, the left and right arrows to step, and R to reset the view.

[First launch](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-onboarding.png) · [Dark preview](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-dark.png) · [Unified score curve](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-score.png)

### Explore the 3D path

The workbench opens in the **World** 3D view. The turquoise line is the camera path estimated from the background. The dashed orange line is the subject’s pelvis path. Switch to **Relative to subject** to hold the subject at the origin. A person running past a camera can then appear as camera motion. The world curves show displacement and elevation relative to the first camera position. The pelvis curves show range and elevation relative to the subject.

Drag to orbit, use the wheel to zoom, and right- or middle-drag to pan. Double-click to reset. A path point or jump marker seeks to the matching video or PNG frame. **Top view** uses the selected coordinate system. The checks show background support, foreground masking, reprojection residuals, directional speed, and high-frequency motion at a common sample rate. If world motion is unobservable, the workbench opens Relative to subject and shows the reason and background coverage.

| Clip and zero-based frame | World travel and units | World view |
|---|---:|---|
| `02_rocky_dock` · 100 | 26.29 relative units, metric scale unresolved | [Relative-scale view](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-model-rocky.png) |
| `04_lalaland_pier` · 153 | Camera 2.15 m, subject 12.68 m | [Metric view](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-model-pier.png) |

Three films have metric paths. Seven have relative-scale paths, including six with gaps. See the evidence table for estimated travel and pose coverage. [Film results](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-track-results.md)

### Blender exports

`--mode world` is the default. The camera follows its world poses and an independent `Subject path` empty follows the pelvis. `--mode subject` parents the camera to `Subject root` for retargeting or task evaluation. Choose a mode before running or build either export from the result. If `world.status` is `unobservable`, only the relative export is offered. The world legend shows cumulative camera and subject distance, their ratio, and each start-to-end displacement. [Download options](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-primary-downloads.png)

For command-line use, use the interpreter shown by **Environment check** or install `tools/requirements.txt` into a separate virtual environment.

```bash
CUDA_VISIBLE_DEVICES="" python tools/track.py \
  --images /path/images --intrinsics /path/intrinsics.json --out /path/trajectory.json
python tools/verify_trajectory.py /path/trajectory.json
blender -b --python-exit-code 1 -P tools/blender_export.py -- \
  --mode world --trajectory /path/trajectory.json --blend /path/camera-world.blend
```

To track a video, use `--video /path/shot.mp4`. Intrinsics can be supplied for either input and use image dimensions, `fx/fy/cx/cy`, and `fps`. `primary_output` identifies `world` as the primary output. It holds metric camera positions, `wxyz` quaternions, and subject positions. The first reliable pelvis anchors the origin and its horizontal forward direction defines −Y. Both modes use Blender Z-up and camera-local −Z forward. When `status` is `unobservable`, the metric world arrays are `null`. `subject_relative` describes the root `frames` used for task evaluation and retargeting. Each pose is anchored at the corresponding pelvis.

Calibrated input defaults to `views-review`, which combines body landmarks and full background rotation. A dynamic head and chest target provides a weak orientation constraint, while ground geometry and foot contact help recover metric scale. Uncalibrated video defaults to `movie`. The landmark model was trained on procedural characters. The calibrated image path assumes a 1.65 m subject by default. Adjust it with `--subject-height`.

The CPU-only container also runs with networking disabled after the build:

```bash
docker build -t camera-trajectory-cpu tools
docker run --rm --network none -v /path/job:/job camera-trajectory-cpu \
  --images /job/images --intrinsics /job/intrinsics.json --out /job/trajectory.json
```

## Measurements

The frozen candidate ran once on holdout-v6. Both entry points used the same 20 clips and 2,500 frames across seven fixed focal lengths from 24 to 85 mm. CPU timing used one logical core and single-threaded OpenCV.

| Entry point | Clips | ATE cm | RotErr ° | RPE | CPU ms/frame |
| --- | ---: | ---: | ---: | ---: | ---: |
| Formal benchmark · PNG + intrinsics (`views-review`) | 20 | 30.31 | 5.87 | 4.72 | 8.48 |
| Convenience input · uncalibrated MP4 (`movie`) | 20 | 56.55 | 6.72 | 5.79 | 10.37 |

Both entry points met the 20 ms budget. The calibrated path missed the 15 cm and 3° targets, and video missed the 40 cm target. [Results by case](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/holdout-v6-results.md)

## Limitations

- Video estimates focal length first from ground vanishing directions, then from repeated square floor tiles. Holdout-v6 accepted 8/20 estimates. The other 12 used the 35 mm default. All 70 mm fast dollies and 85 mm close-ups used the default, contributing substantial error. The workbench reports the estimate source and confidence.
- All ten reference films used the default. Their subject-relative and world poses matched the previous implementation frame for frame. The focal method improved video ATE on two development sets. Real-footage accuracy gains remain unverified.
- For simultaneous camera and target motion, mean unaligned position RMSE was 62.57 cm with calibration and 66.30 cm with video. Both paths produced 2/99 false-visible frames during complete occlusion. Prefer calibrated PNG sequences for metric work and inspect intervals with strong perspective or occlusion.

[Historical source and Blender proxy comparisons](docs/film-preview.jpg)
