# 相机轨迹反求

[English](README.md)

新任务在本地 CPU 上处理视频或标定 PNG 序列，逐帧估计相机相对人物骨盆的位置和朝向。

## 反求相机相对骨盆的轨迹（0.9.2）

点击「反求轨迹」生成一份 `trajectory.json`，可在「自检与导出」下载。它以每一帧的骨盆为原点，坐标轴随骨盆转动。`frames` 中的位置以米为单位，距离根据人体尺寸先验估算，朝向用 wxyz 顺序的单位四元数表示。求解器直接在相机坐标中对相邻帧的骨盆位置与朝向做平滑。工作台回放和 Blender 动画使用同一份结果。历史地面任务可按创建时的参考系回放。

## 安装

在仓库根目录运行 `npm ci` 和 `npm run build:desks`，然后执行 `penguin plugin install /absolute/path/to/package` 注册插件，在宿主插件库中启用工作台。

## 直接用视频反求

0.7.12 起，默认求解器在人物可见时复用头、髋和足部的图像特征估计骨盆方位。相机和躯干持续静止、只有头部区域发生变化时，同一时间段共用一个骨盆系机位。遇到持续遮挡时沿用原有的跨遮挡解算。逐帧的 `stationary_root_weight` 记录静止约束的权重，整段的 `diagnostics.part_heading_enabled` 记录方位融合是否启用。

0.7.5 起，人物横穿画面时，求解器可用原图双髋的位置校正骨盆视线。当多帧躯干纹理支持平移时，它也会校正相对旋转。检测之间的插值帧标为预测。0.7.6 起，朝向检测会在原图和镜像中寻找同一对已跟踪的髋部，并使用该人物的实际视线计算机位方位。

0.7.4 起，默认求解器用原图与镜像中的髋部像素、肩髋尺度和关节相对深度重建两髋连线。连续观测一致时，它约束骨盆竖直轴与该连线垂直，并保留绕两髋连线的倾斜估计。每帧的 `anatomical_tilt_weight` 给出此约束的权重，0 表示该帧沿用已有倾斜估计。Z 表示沿骨盆竖直轴的位移。

在「新建轨迹反求任务」选择单镜头 MP4、MOV 或 WebM，点击「反求轨迹」。服务端使用 FFmpeg 和 ffprobe，按播放时间统一采样到 25 fps，提取长边最多 640 像素的 PNG。每段最长 120 秒，原视频及解码帧各限 1 GiB。

可提供视频正向显示、缩放前的内参 JSON，工作台会相应缩放焦距和主点。有旋转标记的竖屏素材应使用竖屏坐标。只上传视频时使用画面中心作为主点并假设长边视角为 60°，轨迹 JSON 中的 `intrinsics.estimated` 为 `true`，米制距离受该假设影响。

## 反求 PNG 序列

在服务端创建 Python 3.11 虚拟环境，执行 `python -m pip install -r tools/requirements.txt`，将 `PENGUIN_CAMERA_PYTHON` 设为该环境的 Python 绝对路径，再启动工作台。在「新建轨迹反求任务」将输入类型切换为「PNG 序列」，选择一段镜头的全部帧和一个内参 JSON，点击「反求轨迹」。帧文件按名称中的数字排序，可使用 `00000.png` 起连续编号。任务可取消，失败或取消后可复用已上传的文件重新反求。

内参以输入图像像素为单位，整段固定。下例对应 320 × 180、25 fps 的图像。镜头去畸变后，应提供对应的内参。

```json
{"width":320,"height":180,"fx":311.111111,"fy":311.111111,"cx":160,"cy":90,"fps":25}
```

在插件目录运行以下命令。第一次构建会安装依赖，之后推理可完全断网。将 `/data/shot` 换成输入目录，内含 `images/` 和 `intrinsics.json`。

```bash
docker build -t penguin-camera-pelvis tools
mkdir -p output
docker run --rm --network none --user "$(id -u):$(id -g)" \
  -v /data/shot/images:/input/images:ro \
  -v /data/shot/intrinsics.json:/input/intrinsics.json:ro \
  -v "$PWD/output:/output" penguin-camera-pelvis \
  --images /input/images --intrinsics /input/intrinsics.json --out /output/trajectory.json
```

本机运行 `python tools/pelvis_solver.py --subject-only --images /data/shot/images --intrinsics /data/shot/intrinsics.json --out output/trajectory.json`。

## 回放与导出

在「历史任务」选择片段。世界系显示已有的背景参考机位，相对人物视图以每帧的骨盆为原点。世界系的单位以任务记录为准。空格键控制播放，方向键逐帧查看，R 键复位视角。

可下载轨迹 JSON 和 Blender 脚本并放在同一目录，也可直接在工作台生成相对人物的 `.blend`。工作台使用服务端的 Blender，可通过 `PENGUIN_CAMERA_BLENDER` 指定可执行文件，支持 4.2 LTS、4.5 LTS 和 5.3。仅查看结果、下载 JSON 或脚本无需安装 Blender。

以下命令校验轨迹并导出相对骨盆的动画。

```bash
python3 tools/verify_trajectory.py /path/to/trajectory.json
blender -b --python-exit-code 1 -P tools/blender_export.py -- \
  --mode subject --trajectory /path/to/trajectory.json --blend /path/to/camera.blend
```

旧求解器的评测结果见[历史核验记录](docs/reference-audit.md)。
