---
name: camera-trajectory
description: 从视频或标定帧序列以离线 CPU 反求世界系机位及人物路径，并校验、导出到 Blender。
version: 2026.11.27.5
---

# 相机轨迹反求

在应用中心打开「相机轨迹反求」，选视频或 PNG 序列与内参，再填写主体身高。「反求轨迹」在宿主本地运行。勾选「生成 .blend」可选择世界系或相对人物导出。工作台不依赖任何模型服务，推理使用 OpenCV DNN、包内权重和 CPU。

「环境自检」显示 Python、numpy、cv2 和 Blender 的可用性。缺少 Python 依赖时点「一键准备环境」，这一步只做一次，只在装依赖时联网。之后工作台使用工作台保存的项目解释器。缺 Blender 时可在服务端安装后点「重新检查」，或先导出 JSON 与脚本。

## 命令行输入

从已安装包的根目录运行，选用已安装 `tools/requirements.txt` 的本地 Python。把输入放在本机，输出放在可写任务目录。

```bash
CUDA_VISIBLE_DEVICES="" python tools/track.py \
  --video /path/shot.mp4 --subject-height 1.74 --out /path/job/trajectory.json
```

标定帧序列用 `--images /path/images --intrinsics /path/intrinsics.json` 代替 `--video`。帧文件名按时间排序。内参 JSON 写入 `width`、`height`、`fx`、`fy`、`cx`、`cy`、`fps`。视频也可用 `--intrinsics` 覆盖估计值。固定焦距且已知当前画幅的 35 mm 等效焦距时，在工作台填写该值，或用 `--focal-mm 70`（范围 8–250 mm）。主点取画面中心，留空使用自动估计。优先选择连续单镜头，并按可见主体填写身高以锚定米制尺度。

## 校验和导出

1. 执行 `python tools/verify_trajectory.py /path/job/trajectory.json`。检查帧数、时间戳、单位四元数、背景残差、主体观测覆盖和旋转高频能量。电影无真值时，自检指标用于排序和检查低置信段。
2. 先在工作台同步检查视频、世界系机位与人物路径、位移及仰角曲线。特别检查切镜、主体遮挡、身体裁切和锐利扫镜附近。
3. 工作台可直接下载 JSON、`build_camera_in_blender.py` 及可选 `.blend`。将 JSON 和脚本放在同一目录，从 Blender 的 Scripting 工作区打开脚本并执行 Run Script。命令行也可运行：

   ```bash
   blender -b --python-exit-code 1 -P tools/blender_export.py -- \
     --mode world --trajectory /path/job/trajectory.json --blend /path/job/camera-world.blend
   ```

4. 世界系不可解时查看 `world.reason_codes` 和背景占比。需要任务口径或换人重拍时，明确用 `--mode subject`。
5. 如果 Blender 可执行文件缺失，保留已校验的 JSON，使用脚本在装有 Blender 5.3 的机器中导入，也兼容 4.2 和 4.5 LTS。工作台默认从服务端 `PATH` 查找 `blender-5.3`，然后查找 `blender`。配置 `PENGUIN_CAMERA_BLENDER` 的绝对路径可覆盖查找结果。如果轨迹主体丢失，优先缩短到可见的单镜头、补准确内参与身高，然后重新运行。若旋转或构图仍漂移，注明低置信时间段后交给使用者复核。标定帧序列默认用 `views-review` 融合动态人体地标和背景几何，参考身高 1.65 m。用 `--variant smooth` 可复现纯几何基线。
