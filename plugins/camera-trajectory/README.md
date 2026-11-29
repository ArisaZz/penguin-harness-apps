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

The tracker was frozen before evaluating holdout-v9 once. The set contains 20 synthetic clips, 2,500 frames, and seven fixed focal lengths from 24 to 85 mm. All three paths used the calibrated synthetic subject height of 1.65 m, one logical CPU core, and single-threaded OpenCV. Unaligned position RMSE compares the original pelvis coordinates directly. ATE first applies a single rigid alignment.

| Entry point | Aligned ATE cm | Unaligned position RMSE cm | RotErr ° | RPE | CPU ms/frame |
| --- | ---: | ---: | ---: | ---: | ---: |
| Calibrated PNG + intrinsics | 47.12 | 74.19 | 11.26 | 6.34 | 8.52 |
| Default automatic video | 73.98 | 134.14 | 12.91 | 7.78 | 10.34 |
| Video with correct equivalent focal length | 52.57 | 83.98 | 11.14 | 6.64 | 8.49 |

All three paths stayed under 20 ms. The calibrated PNG and default video paths missed their precision targets. Holdout-v9 uses a revised reference and evaluation contract, new samples, and the same tracker as v8. [Reference audit](docs/reference-audit.md) · [Historical v8 comparison](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/holdout-v8-results.md)

## Limitations

- Automatic video fell back to 35 mm on 11 of 20 clips. Supplying the correct focal length gave 52.57 cm ATE. The calibrated PNG path had unaligned position RMSE of 455.47 cm on fast orbit `009` and 289.95 cm on simultaneous motion `018`.
- All three paths marked 0 of 79 fully occluded frames as visible. Long occlusions leave gaps in direct subject observations and still produce large pose errors.
- On two real TUM RGB-D clips with independent camera motion capture, world output had relative scale only. On `walking_xyz`, the final displacement direction was off by 120.37°. The ten reference films support qualitative checks. Absolute real-world camera accuracy remains unverified. [Motion-capture comparison](docs/reference-audit.md) · [Qualitative film checks](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-track-results.md)

[Historical source and Blender proxy comparisons](docs/film-preview.jpg)
