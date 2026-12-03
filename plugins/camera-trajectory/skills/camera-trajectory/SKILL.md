---
name: camera-trajectory
description: 从单目视频或标定 PNG 恢复相机相对人物骨盆的逐帧位姿并导出 Blender 动画。
version: 2026.12.03.11
---

# 相机轨迹反求与导出

打开「新建轨迹反求任务」，选择单镜头 MP4、MOV 或 WebM 后点击「反求轨迹」。视频自动按 25 fps 转为 PNG，可选填正向画面的标定内参；未填时按长边 60° 视角估算。已有 PNG 可切换「输入类型」到「PNG 序列」，选择帧与固定内参 JSON。服务端通过 `PENGUIN_CAMERA_PYTHON` 选择装有 `tools/requirements.txt` 的解释器。每次反求生成一份 `trajectory.json`。`frames` 中的相机位置相对于当帧骨盆，以米为单位，尺度来自固定人体尺寸先验。朝向由 wxyz 顺序的四元数表示。

新任务回放相机相对骨盆的轨迹，历史任务按创建时的参考系回放。

从工作台下载轨迹 JSON 和 Blender 脚本，也可在服务端生成对应坐标系的 `.blend`。命令行使用插件中的校验和导出工具：

```bash
python3 tools/verify_trajectory.py /path/to/trajectory.json
blender -b --python-exit-code 1 -P tools/blender_export.py -- \
  --mode subject --trajectory /path/to/trajectory.json --blend /path/to/camera.blend
```

服务端通过 `PENGUIN_CAMERA_BLENDER` 或系统安装路径定位 Blender。
