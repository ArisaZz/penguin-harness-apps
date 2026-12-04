---
name: camera-trajectory
description: 从单目视频或标定 PNG 恢复场景机位和骨盆系轨迹，复核地面参考并导出 Blender 动画。
version: 2026.12.04.1
---

# 相机轨迹反求与导出

打开「新建轨迹反求任务」，选择单镜头 MP4、MOV 或 WebM 后点击「反求轨迹」。视频自动按 25 fps 转为 PNG，可选填正向画面的标定内参；未填时按长边 60° 视角估算。已有 PNG 可切换「输入类型」到「PNG 序列」，选择帧与固定内参 JSON。服务端通过 `PENGUIN_CAMERA_PYTHON` 选择装有 `tools/requirements.txt` 的解释器。新任务的主 JSON 使用固定地面系，`frames` 记录相机中心与 wxyz 四元数。地面标定可选自动识别、输入已知方砖边长或标记首帧实测矩形。按 `unit` 区分米制与相对尺度。位姿缺测帧为 null。

固定地面任务的回放显示相机相对人物骨盆的位置和朝向。新任务点击一次「反求轨迹」会依次计算地面和骨盆相对轨迹。两份 JSON 均在「自检与导出」下载，可按需生成对应的 Blender 动画。

从工作台下载轨迹 JSON 和 Blender 脚本，也可在服务端生成对应坐标系的 `.blend`。命令行使用插件中的校验和导出工具：

```bash
python3 tools/verify_trajectory.py /path/to/trajectory.json
blender -b --python-exit-code 1 -P tools/blender_export.py -- \
  --mode world --trajectory /path/to/trajectory.json --blend /path/to/camera-world.blend
```

使用下载的 `subject-trajectory.json` 与 `--mode subject` 导出相对人物动画。服务端通过 `PENGUIN_CAMERA_BLENDER` 或系统安装路径定位 Blender。
