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
| `04_lalaland_pier` · 153 | Camera 2.18 m, subject 8.28 m | [Earlier screenshot](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-model-pier.png) |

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

To track a video, use `--video /path/shot.mp4`. For a fixed lens with a known 35 mm equivalent focal length for this framing, enter it in the workbench video form (8–250 mm) or pass `--focal-mm 70`. This uses the image center as the principal point. Leave the field blank for automatic calibration. Full intrinsics can be supplied for either input and use image dimensions, `fx/fy/cx/cy`, and `fps`. `primary_output` identifies `world` as the primary output. It holds metric camera positions, `wxyz` quaternions, and subject positions. The first reliable pelvis anchors the origin and its horizontal forward direction defines −Y. Both modes use Blender Z-up and camera-local −Z forward. When `status` is `unobservable`, the metric world arrays are `null`. `subject_relative` describes the root `frames` used for task evaluation and retargeting. Each pose is anchored at the corresponding pelvis.

Calibrated input defaults to `views-review`, which combines body landmarks and full background rotation. A dynamic head and chest target provides a weak orientation constraint, while ground geometry and foot contact help recover metric scale. Uncalibrated video defaults to `movie`. The landmark model was trained on procedural characters. The calibrated image path assumes a 1.65 m subject by default. Adjust it with `--subject-height`.

The CPU-only container also runs with networking disabled after the build:

```bash
docker build -t camera-trajectory-cpu tools
docker run --rm --network none -v /path/job:/job camera-trajectory-cpu \
  --images /job/images --intrinsics /job/intrinsics.json --out /job/trajectory.json
```

## Measurements

We compared frozen versions once on 20 new holdout-v12 clips after checking the Blender references and frame timestamps. The set contains 2,500 frames at seven fixed focal lengths from 24 to 85 mm. All paths used the synthetic subject's calibrated height of 1.65 m. Timing used one logical CPU core and single-threaded OpenCV. Unaligned position RMSE compares the original pelvis-frame coordinates. ATE uses one whole-trajectory rigid alignment.

| Entry point | Aligned ATE cm | Unaligned position RMSE cm | RotErr ° | RPE | CPU ms/frame |
| --- | ---: | ---: | ---: | ---: | ---: |
| Calibrated PNG + intrinsics | 30.35 → 26.44 | 45.56 → 39.81 | 4.83 → 4.17 | 4.17 → 3.99 | 11.15 → 11.92 |
| Default automatic video | 37.89 → 37.89 | 61.82 → 61.82 | 5.58 → 5.58 | 4.61 → 4.61 | 15.32 → 15.97 |
| Video with correct equivalent focal length | 33.30 → 29.48 | 50.44 → 44.83 | 5.44 → 4.76 | 4.49 → 4.32 | 10.55 → 10.96 |

Default video met the 40 cm target. Calibrated images still missed the 15 cm and 3° targets. The automatic lens estimate uses a shared floor lattice or a verified proxy prior, with 5 of 20 clips falling back to 35 mm. Known intrinsics let the pose estimator use the measured floor and independent hip and shoulder landmarks. All three paths averaged under 20 ms per frame. [Reference checks and paired results](docs/reference-audit.md)

## Limitations

- These precision gains were measured on procedural proxies. In the independently moving camera and subject clip `018`, calibrated input reached 86.79 cm ATE and 13.81° rotation error. For `017`, video reached 109.57 cm ATE with automatic focal length and 104.41 cm with the correct focal length.
- All ten reference films kept their general-video path and identical trajectory output. The two real TUM RGB-D motion-capture sequences still have relative scale only. The `walking_xyz` world-camera endpoint direction is off by 120.37°. [Motion-capture reference](docs/reference-audit.md) · [Qualitative film review](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-track-results.md)

[Historical source and Blender proxy comparisons](docs/film-preview.jpg)
