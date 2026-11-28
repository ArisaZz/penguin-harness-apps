# Camera Trajectory

[简体中文](README.zh.md)

Recover an animated world-space camera and subject path from a monocular video or a calibrated PNG sequence. The workbench runs OpenCV and the bundled weights locally. The latest stable Blender 5.3 release is the default and the acceptance-test version. Blender 4.2 and 4.5 LTS are also supported.

## Install and run

1. Extract the plugin tarball or run `npm ci` and `npm run build:desks` in this repository. Install the resulting package directory with `penguin plugin install /absolute/path/to/package`. In the target Agent’s Plugins settings, install Camera Trajectory from the library to add its App Center shortcut.
2. Open the workbench in App Center and review **Environment check**. The server uses `PENGUIN_CAMERA_PYTHON` when set. Otherwise it checks `python` first on Windows and `python3` first elsewhere. Python 3.10 or newer is supported. If `numpy` or `cv2` is missing, or OpenCV is older than 4.10, select **Set up environment** once. The server creates a project virtual environment, prefers `uv` when available, and activates the interpreter after verifying both imports. Internet access is used during dependency installation. Local tracking runs offline.
3. To download `.blend` files, install Blender 5.3 on the server. The service looks for `blender-5.3` on `PATH`, then `blender`. On Windows it checks the standard Blender 5.3, 4.5 and 4.2 Program Files locations before `PATH`. Set `PENGUIN_CAMERA_BLENDER` to the absolute path of the executable to override discovery, and restart the service after changing its environment. Select **Check again** once Blender is available. To use Blender 4.2 or 4.5 LTS, export from the same trajectory JSON with that version.

Open Camera Trajectory in App Center and choose a video or a PNG sequence. MP4, MOV and WebM files can be up to 48 MiB. For a PNG sequence, provide `intrinsics.json` and choose calibrated dynamic rotation, the legacy calibrated comparison, or movie tracking. Frames are ordered by filename, and the sequence can be up to 1 GiB. Either input can contain up to 3,000 frames. Set the estimated subject height and select Build .blend if needed. **Track video** runs locally and works offline. **Run with Agent** uses the Project’s default model to call the local tools and streams the Agent’s progress. The model receives the task instructions and file paths.

Review the video or use the sequence scrubber, then compare the world and pelvis paths and check the diagnostics after tracking. Download the generated `.blend`, or save the JSON and Blender script side by side and run the script in Blender’s Scripting workspace.

**Optimization history** shows a chronological capability index out of 100. The weights are accuracy 45%, world tracking 20%, robustness 20% and efficiency 15%. Gains are retained only with comparable evidence. The original metrics and rejected trials are available in the point details. Dotted product milestones carry no weight. [Round data](docs/evolution.json)

### Get started

Try the bundled synthetic orbit from the empty state. It runs locally and opens the 3D view with a JSON download. If an Agent session fails, the workbench retries locally and shows the cause. [Sample layout](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-sample-layout.png) Drop a video, or PNG frames and intrinsics, into the upload area to see file details. Reopen the three-step guide from the header. Local jobs show decoding, foreground, geometry and temporal progress, plus export when requested. Cancel a running local job in the workbench. Stop an active Agent session from the host. Open the 3D legend for the frustum and path. Use Space to play or pause, the left and right arrows to step, and R to reset the view.

[First launch](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-onboarding.png) · [Dark preview](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-dark.png) · [Unified score curve](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-score.png)

### Explore the 3D path

The workbench opens in the **World** 3D view. The turquoise line is the camera path estimated from the background. The dashed orange line is the subject’s pelvis path. Switch to **Relative to subject** to hold the subject at the origin. A person running past a camera can then appear as camera motion. The world curves show displacement and elevation relative to the first camera position. The pelvis curves show range and elevation relative to the subject.

Drag to orbit, use the wheel to zoom, and right- or middle-drag to pan. Double-click to reset. A path point or jump marker seeks to the matching video or PNG frame. **Top view** uses the selected coordinate system. The checks show background support, foreground masking, reprojection residuals, directional speed, and high-frequency motion at a common sample rate. If world motion is unobservable, the workbench opens Relative to subject and shows the reason and background coverage.

| Clip and zero-based frame | World / pelvis camera extent | Same-frame screenshots |
|---|---:|---|
| `02_rocky_dock` · 100 | Unavailable / 12.61 m, ratio unavailable | [Relative preview and reasons](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-primary-rocky-relative.png) |
| `04_lalaland_pier` · 153 | 2.29 / 7.46 m (30.7%) | [World](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-primary-pier-world.png) · [Pelvis](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-primary-pier-relative.png) |

Rocky Dock has insufficient ground constraints across frames 1–85. Background features move, and metric translation remains unresolved. At the La La Land pier, the subject closes the gap by about 2.33 m while the background estimate puts the camera 2.25 m back along its initial viewing axis, with a 0.21 m lateral excursion. Two fixed background details shrink in the first 100 frames. [Background evidence and jump frames](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-track-results.md)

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

Holdout-v5 evaluated the frozen candidate once on 40 clips and 5,000 frames per entry point. The benchmark includes seven fixed focal lengths from 24 to 85 mm. CPU timing uses one logical core and single-threaded OpenCV.

| Entry point | Clips | ATE cm | RotErr ° | RPE | CPU ms/frame |
| --- | ---: | ---: | ---: | ---: | ---: |
| Formal benchmark · PNG + intrinsics (`views-review`) | 40 | 33.94 | 6.67 | 4.96 | 9.13 |
| Convenience input · uncalibrated MP4 (`movie`) | 40 | 86.84 | 11.44 | 10.57 | 10.13 |

Movie input uses ground vanishing lines to estimate a fixed focal length when enough views agree. It estimates the principal point when the data constrain it. The diagnostics show confidence and identify the 35 mm fallback. [Lens diagnostics](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-lens.png) · [Validation by case](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/holdout-v5-results.md)

## Limitations

- A paired 20-clip training trial of architectural lines and an independent body-height check accepted 6/20 with either method and kept ATE at 64.36 cm. The released gate remains in use. Historical v5 video calibration fell back on 33/40 clips. [Lens trial](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/lens-structure-results.md)

- The final gate fell back to 35 mm for all ten supplied film clips. A paired synthetic training set improved. The film comparison gives geometry, scale, jitter, and composition proxies. [Film comparison by clip](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/movie-lens-results.md)
- With simultaneous target and camera motion, mean unaligned position RMSE was 132.59 cm with calibration and 189.46 cm with video. Prefer the calibrated input for metric comparisons.
- Full occlusion yielded 3/210 and 4/210 false-visible frames, respectively. Check the trajectory around hidden intervals.

[Historical source and Blender proxy comparisons](docs/film-preview.jpg)
