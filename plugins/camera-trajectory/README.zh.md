# 相机轨迹反求

[English](README.md)

工作台接受视频，也接受带固定相机内参的 PNG 序列，在本地 CPU 上估计相机相对于每帧人物骨盆的六自由度位姿。历史视频和 PNG 任务可继续回放。当前模型针对 Blender Workbench 合成人物。

## 地面辅助骨盆求解（0.8.4）

侧向跟拍时，求解器会把估计的骨盆位置投回原图，并与原图、镜像中都能辨认的双髋中点对照。如果偏差持续存在，就用可见的髋部校正位置，并用多帧肩髋观测复核朝向。短暂缺测的髋部位置会标为预测。

整幅画面的估计多次偏离横穿人物时，求解器会先对齐背景，找出相对背景移动的区域，再在原图和镜像中检查肩、髋关键点。只有同一人的躯干能连续跟踪时才启用这条轨迹。遮挡期间继续逐帧输出，并标明哪些位置来自预测。肩髋朝向另行核验，需要相邻时刻的观测支持。缺少朝向观测时，沿用邻近的可靠朝向或在两次可靠朝向之间插值，背景支持的镜头转动仍计入相对轨迹。

新任务默认回放和导出 JSON 根级 `frames` 的骨盆相对位姿。求解时先用背景估计镜头转向，在补偿镜头转动后校正人体的帧间抖动。如果方格地面和双脚连续站稳至少 0.4 秒提供了尺度，还会沿地面定位躯干，在原图重新测量骨盆位置和人体朝向。脚下原点取首次站立时两脚的中点。人物此后可以移动、转身或下蹲。`world` 保留独立的场景机位供切换复核。

其余有可靠背景的片段显示「世界系」，以首个受支持的机位为原点，单位为相对单位。缺测帧的机位为 `null`，Blender 导出使用最长连续片段。场景轨迹和骨盆轨迹都可在同一任务中复核。运行 `python evaluation/score_ground.py trajectory.json --truth truth.json` 可按 Blender 世界真值评分。[本轮实验与结果](docs/standing-ground.zh.md)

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

已下载随附镜像归档时，可执行 `zstd -dc penguin-camera-pelvis-0.6.0.docker.tar.zst | docker load`，并在上述运行命令中使用镜像名 `penguin-camera-pelvis:0.6.0`。

本机命令为 `python tools/pelvis_solver.py --images /data/shot/images --intrinsics /data/shot/intrinsics.json --out output/trajectory.json`。输出按帧给出米制相机位置和 `(qw,qx,qy,qz)` 单位四元数。骨盆局部轴随人物转身和倾斜，直立时 +X 朝人物左侧、−Y 朝人物前方、+Z 朝头顶。相机沿自身 −Z 观察。人体尺度来自固定的 1.65 m 素模先验。可在 `frames[].observation` 查看观测、中断预测和恢复状态，置信不足的整段会报告失败。视频与 PNG 入口默认使用 `anatomical`。它在原图与镜像中核对同一人的左右髋和肩，结合骨盆到相机的视线估计有符号的水平方位。连续观测用于约束转向，短缺口使用邻近观测，长缺口降低其权重。逐帧的 `anatomical_heading_observed` 表示取得了镜像一致的观测，`anatomical_heading_weight` 表示局部拟合的支持度，`anatomical_heading_adjustment_deg` 表示融合后相对头部阶段的有符号角度变化。可用 `--variant headvote` 复测 0.7.1。每帧的 `pelvis_occlusion_score` 表示图像显示骨盆被遮挡的程度，`occlusion_bridged` 标记借助前后可见片段插值恢复的帧。可用 `occlusion_recovery` 和 `occlusion_bracket_s` 查看恢复方式与两侧锚点的时间间隔。`head_heading_support` 给出当前帧头部观测的支持度，`head_heading_adjustment_deg` 为实际施加的有符号水平角修正。选择 `--variant arcs` 可复测 0.5.1，`--variant anchors` 可复测 0.5.0，`--variant motion` 可复测 0.4.0，`--variant detail` 可复测 0.3.0。逐片误差与单核耗时见[遮挡后朝向专项与标准留出实测](docs/pelvis-reacquire.zh.md)。原始五轮取舍见[0.3.0 实测报告](docs/pelvis-evaluation.zh.md)。

## 回放与导出

在「历史任务」选择片段。世界系显示已有的背景参考机位，相对人物视图以每帧的骨盆为原点。世界系的单位以任务记录为准。空格键控制播放，方向键逐帧查看，R 键复位视角。

可下载轨迹 JSON 和 Blender 脚本并放在同一目录，也可直接在工作台生成世界系或相对人物的 `.blend`。工作台使用服务端的 Blender，可通过 `PENGUIN_CAMERA_BLENDER` 指定可执行文件，支持 4.2 LTS、4.5 LTS 和 5.3。仅查看结果、下载 JSON 或脚本无需安装 Blender。

校验已有轨迹并导出世界系动画：

```bash
python3 tools/verify_trajectory.py /path/to/trajectory.json
blender -b --python-exit-code 1 -P tools/blender_export.py -- \
  --mode world --trajectory /path/to/trajectory.json --blend /path/to/camera-world.blend
```

相对人物动画使用 `--mode subject`。旧求解器的评测结果见[历史核验记录](docs/reference-audit.md)。
