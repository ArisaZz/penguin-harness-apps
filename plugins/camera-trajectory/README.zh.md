# 相机轨迹反求

[English](README.md)

从单目视频或 PNG 序列反求世界系机位与人物路径，导出 Blender 动画。默认与验收使用最新正式版 Blender 5.3，兼容 4.2 和 4.5 LTS。工作台不依赖任何模型服务。反求使用 OpenCV DNN、包内权重和 CPU，在宿主本地离线执行。

## 安装

1. 从插件 tarball 解压，或在本仓库用 Node 24 执行 `npm ci` 和 `npm run build:desks`，得到 `plugins/camera-trajectory`。使用 `penguin plugin install /absolute/path/to/package` 将解压目录或源码包目录注册到 PenguinHarness 的插件库。在宿主的插件库中启用相机轨迹反求，应用中心随后显示工作台。
2. 在应用中心打开工作台，查看「环境自检」。服务端优先使用 `PENGUIN_CAMERA_PYTHON`。默认在 Windows 查找 `python` 再找 `python3`，其他平台顺序相反。支持 Python 3.10 或更高版本。缺少 `numpy` 或 `cv2`，或 OpenCV 低于 4.10 时，点「一键准备环境」。这一步只做一次，只在装依赖时联网。服务端建立该项目的虚拟环境，优先用 `uv`，没有时用 `pip`。通过导入检查后自动保存并启用解释器路径。
3. 如需直接下载 `.blend`，在服务端安装 Blender 5.3。Linux 等平台从服务端 `PATH` 先查找 `blender-5.3`，再查找 `blender`。Windows 依次检查 Program Files 下 Blender 5.3、4.5、4.2 的官方安装目录，再查询 `PATH`。可用 `PENGUIN_CAMERA_BLENDER` 指定可执行文件的绝对路径，修改服务端环境后需重启服务。安装后点「重新检查」。如需在 4.2 或 4.5 LTS 中使用，可用对应版本从同一份轨迹 JSON 导出。

## 使用

打开应用中心中的「相机轨迹反求」，选择「视频」或「PNG 序列 + 内参」。视频支持 MP4、MOV、WebM，上传上限 48 MiB。PNG 序列按文件名的数字顺序处理，需上传 `intrinsics.json`，总上限 1 GiB。两种输入最多 3,000 帧。序列可选「标定 · 动态朝向」「标定 · 历史对照」或「电影跟踪」。填写主体身高，按需勾选「生成 .blend」。

- 点击「反求轨迹」可离线直跑。

任务完成后可播放视频或拖动序列帧进度条、点击曲线选时，对照世界系和骨盆系，查看背景残差与主体覆盖，再下载轨迹 JSON、Blender 脚本和已生成的 `.blend`。执行脚本时将 `trajectory.json` 放在 `build_camera_in_blender.py` 旁边。[本地工具说明](skills/camera-trajectory/SKILL.md)

工作台底部默认显示 0–100 综合能力分。精度、世界系、鲁棒性、效率的权重分别是 45%、20%、20%、15%。主线累计有证据且保留的能力，悬停查看折名、逐轮原始指标和淘汰原因。产品里程碑以竖线标出。[原始轮次数据](docs/evolution.json)

### 第一次使用

空状态可点「用示例片段试试」，本地反求内置合成环绕并提供 3D 和 JSON 下载。发生错误时状态区显示阶段、进程退出码或信号以及错误摘要。[示例布局与导出](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-sample-layout.png)上传框支持拖入视频，或拖入 PNG 与内参文件，并显示文件大小、分辨率及可读时长。顶部「操作引导」可重新打开三步提示。本地任务展示解码、前景、几何、时序及按需导出的进度，运行中可取消。3D 图例可点「这是什么？」查看。空格播放或暂停，左右键逐帧，R 复位视角。

[初次使用](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-onboarding.png) · [深色预览](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-dark.png) · [统一分数曲线](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-score.png)

### 查看 3D 轨迹

工作台默认打开「3D 视图」的世界系。青线和小点是根据静态背景估计的机位，橙色虚线是人物骨盆路径。切到「相机相对人物」后，骨盆固定在原点，人物运动也会表现为相机相对运动。视锥使用相应坐标系的四元数。世界系底部曲线显示机位相对首帧的位移和仰角，骨盆系显示距离骨盆的距离和仰角。

左键拖动旋转，滚轮缩放，右键或中键拖动平移。双击复位，点轨迹小点或诊断中的跳变帧可同步选时。「俯视图」用同一坐标系展示。诊断面板显示背景特征、遮罩、残差、单向速度和同采样率的高频对照。世界系不可解时显示低可信，工作台自动显示「相机相对人物」，并保留该模式的导出。

| 片段／对照帧（从 0 编号） | 世界系路程及单位 | 世界系截图 |
|---|---:|---|
| `02_rocky_dock` · 100 | 机位累计 26.29 相对单位，米制未知 | [相对尺度](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-model-rocky.png) |
| `04_lalaland_pier` · 153 | 机位累计 2.18 m，人物 8.28 m | [历史截图](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-model-pier.png) |

十段真片现有三段米制、七段相对尺度，其中六段相对轨迹有缺测。工作台为缺测帧断开路径。总路程和覆盖率见复核表。[逐片结果](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-track-results.md)

### Blender 导出

默认 `--mode world`。相机按世界位姿动画，独立空物体 `Subject path` 按每帧骨盆世界位置移动。「相机相对人物」对应 `--mode subject`，相机挂在 `Subject root` 下，适合任务验收和替换虚拟人物重拍。工作台可在提交时选模式，也可在结果区分别生成和下载。世界系图例显示机位、人物累计路程、两者比值和首尾净位移。[下载按钮](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-primary-downloads.png)

### 命令行

命令行运行可复用自检中显示的解释器，或在独立虚拟环境用 `python -m pip install -r tools/requirements.txt` 安装两个依赖。`cv2` 由 `opencv-python-headless` 提供。

```bash
CUDA_VISIBLE_DEVICES="" python tools/track.py \
  --images /path/images --intrinsics /path/intrinsics.json --out /path/trajectory.json
python tools/verify_trajectory.py /path/trajectory.json
blender -b --python-exit-code 1 -P tools/blender_export.py -- \
  --mode world --trajectory /path/trajectory.json --blend /path/camera-world.blend
```

视频输入使用 `--video /path/shot.mp4`。固定焦距且已知当前画幅的 35 mm 等效焦距时，可在工作台视频表单填写（8–250 mm），或在命令行加 `--focal-mm 70`。留空自动估计。该选项使用画面中心主点。可用 `--intrinsics` 提供完整标定。内参包括像素尺寸、`fx/fy/cx/cy` 和 `fps`。`primary_output` 将 `world` 标为主输出，包含米制机位、`wxyz` 四元数和人物轨迹。首帧可靠骨盆锚定原点，其水平前向为 −Y。两套坐标都采用 Blender Z 向上、相机局部 −Z 朝前。世界系证据不足时，`status` 为 `unobservable`，路径为 `null`。`subject_relative` 说明历史 `frames` 的任务验收与重拍用途，以每帧骨盆为原点。

标定输入默认使用 `views-review`，结合人体地标与背景的完整旋转估计朝向，以动态头胸目标作弱约束。地面几何和足部接触提供米制尺度证据。无内参视频默认使用 `movie`。地标模型在程序化人形上训练。标定帧的默认身高为 1.65 m，可用 `--subject-height` 覆盖。

CPU 容器可在构建完成后断网运行：

```bash
docker build -t camera-trajectory-cpu tools
docker run --rm --network none -v /path/job:/job camera-trajectory-cpu \
  --images /job/images --intrinsics /job/intrinsics.json --out /job/trajectory.json
```

## 指标

全新的 holdout-v23 先核验 Blender 参考位姿与帧时间，再一次性配对冻结的 v19 和 v23。20 段、2,500 帧、24–85 mm 七档定焦，各入口均用标定身高 1.65 m。计时固定单逻辑核，OpenCV 单线程。原坐标位置 RMSE 直接比较骨盆系，ATE 允许整段刚体对齐。

| 入口 | 对齐 ATE cm | 原坐标位置 RMSE cm | RotErr ° | RPE | CPU ms/帧 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 正式 · PNG + 内参 | 10.38 → 10.37 | 17.04 → 17.00 | 2.29 → 2.28 | 2.59 → 2.60 | 12.25 → 12.44 |
| 默认 · 自动视频 | 21.21 → 21.38 | 31.86 → 31.50 | 3.87 → 3.82 | 3.37 → 3.37 | 14.64 → 14.94 |
| 视频 · 提供正确等效焦距 | 18.40 → 18.44 | 26.26 → 25.99 | 3.58 → 3.54 | 3.26 → 3.25 | 11.45 → 11.77 |

正式入口为 10.37 cm／2.28°，达到 15 cm／3° 标准。默认视频为 21.38 cm，达到 40 cm 的位置标准。最慢单段平均每帧 16.44 ms。标定入口要求局部图像提供较强的角度证据才修正航向。程序化人物视频复用原图和镜像的批推理。 [真值核验与配对结果](docs/reference-audit.md#v23-同批配对结果)

## 局限

- 这些精度值来自程序化人体。独立同动 `018` 的正式 ATE 为 14.07→13.91 cm。该片默认视频的位置误差为 39.51→42.86 cm，旋转误差为 6.51→5.34°。历史难片仍有 35.84 cm 的标定位置误差。
- 十段参考电影保持同一通用路径与输出。两段有独立动捕的 TUM 真片只有相对尺度，`walking_xyz` 的世界机位末端方向仍偏 120.37°。 [动捕对照](docs/reference-audit.md#真实相机的独立参考) · [电影定性复核](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-track-results.md)

[历史原片与 Blender 代理对照](docs/film-preview.jpg)
