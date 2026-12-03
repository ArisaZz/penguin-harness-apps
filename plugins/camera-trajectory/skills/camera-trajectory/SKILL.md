---
name: camera-trajectory
description: 从单目视频或标定 PNG 恢复场景机位和骨盆系轨迹，复核地面参考并导出 Blender 动画。
version: 2026.12.03.1
---

# 相机轨迹反求与导出

打开「新建轨迹反求任务」，选择单镜头 MP4、MOV 或 WebM 后点击「反求轨迹」。视频自动按 25 fps 转为 PNG，可选填正向画面的标定内参；未填时按长边 60° 视角估算。已有 PNG 可切换「输入类型」到「PNG 序列」，选择帧与固定内参 JSON。服务端通过 `PENGUIN_CAMERA_PYTHON` 选择装有 `tools/requirements.txt` 的解释器。JSON 的 frames 在每帧的完整骨盆坐标系下，平移采用米、旋转采用 wxyz 四元数。开发评测可运行 `evaluation/trial.py` 比较任意一对已注册的求解器，并从 `round.json` 读取所选版本。

在工作台的「历史任务」选择已完成的任务，用视频或序列帧核对世界系与相对人物的轨迹。结果只含骨盆系时选择「相机相对人物」。「站立地面系」以首次可靠站稳时的双脚中点为固定原点。「世界系」若显示首个机位和相对单位，应按相对尺度解读。空缺区间没有可连接的相机位姿。

从工作台下载轨迹 JSON 和 Blender 脚本，也可在服务端生成对应坐标系的 `.blend`。命令行使用插件中的校验和导出工具：

```bash
python3 tools/verify_trajectory.py /path/to/trajectory.json
blender -b --python-exit-code 1 -P tools/blender_export.py -- \
  --mode world --trajectory /path/to/trajectory.json --blend /path/to/camera-world.blend
```

使用 `--mode subject` 导出相对人物动画。服务端通过 `PENGUIN_CAMERA_BLENDER` 或系统安装路径定位 Blender。
