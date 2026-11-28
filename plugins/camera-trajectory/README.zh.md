# 相机轨迹反求

[English](README.md)

从单目视频或 PNG 序列反求世界系机位与人物路径，导出 Blender 动画。默认与验收使用最新正式版 Blender 5.3，兼容 4.2 和 4.5 LTS。工作台默认在本地用 CPU 和包内权重处理视频，也可交给项目配置的 Agent 调用本地工具。

## 安装

1. 从插件 tarball 解压，或在本仓库用 Node 24 执行 `npm ci` 和 `npm run build:desks`，得到 `plugins/camera-trajectory`。使用 `penguin plugin install /absolute/path/to/package` 将解压目录或源码包目录注册到 PenguinHarness 的插件库。在目标 Agent 的「插件」中从插件库安装相机轨迹反求，应用中心随后显示工作台。
2. 在应用中心打开工作台，查看「环境自检」。服务端优先使用 `PENGUIN_CAMERA_PYTHON`。默认在 Windows 查找 `python` 再找 `python3`，其他平台顺序相反。支持 Python 3.10 或更高版本。缺少 `numpy` 或 `cv2`，或 OpenCV 低于 4.10 时，点「一键准备环境」。这一步只做一次，只在装依赖时联网。服务端建立该项目的虚拟环境，优先用 `uv`，没有时用 `pip`。通过导入检查后自动保存并启用解释器路径。
3. 如需直接下载 `.blend`，在服务端安装 Blender 5.3。Linux 等平台从服务端 `PATH` 先查找 `blender-5.3`，再查找 `blender`。Windows 依次检查 Program Files 下 Blender 5.3、4.5、4.2 的官方安装目录，再查询 `PATH`。可用 `PENGUIN_CAMERA_BLENDER` 指定可执行文件的绝对路径，修改服务端环境后需重启服务。安装后点「重新检查」。如需在 4.2 或 4.5 LTS 中使用，可用对应版本从同一份轨迹 JSON 导出。

## 使用

打开应用中心中的「相机轨迹反求」，选择「视频」或「PNG 序列 + 内参」。视频支持 MP4、MOV、WebM，上传上限 48 MiB。PNG 序列按文件名的数字顺序处理，需上传 `intrinsics.json`，总上限 1 GiB。两种输入最多 3,000 帧。序列可选「标定 · 动态朝向」「标定 · 历史对照」或「电影跟踪」。填写主体身高，按需勾选「生成 .blend」。

- 点击「反求轨迹」可离线直跑。
- 点击「交给 Agent 运行」会调用项目默认模型。工作台显示 Agent 回复和工具进度，跟踪和导出在宿主本机执行。模型接收任务指令和文件路径。

任务完成后可播放视频或拖动序列帧进度条、点击曲线选时，对照世界系和骨盆系，查看背景残差与主体覆盖，再下载轨迹 JSON、Blender 脚本和已生成的 `.blend`。执行脚本时将 `trajectory.json` 放在 `build_camera_in_blender.py` 旁边。[Agent 指令模板](skills/camera-trajectory/SKILL.md)

工作台底部默认显示 0–100 综合能力分。精度、世界系、鲁棒性、效率的权重分别是 45%、20%、20%、15%。主线累计有证据且保留的能力，悬停查看折名、逐轮原始指标和淘汰原因。产品里程碑以竖线标出。[原始轮次数据](docs/evolution.json)

### 第一次使用

空状态可点「用示例片段试试」，本地反求内置合成环绕并提供 3D 和 JSON 下载。Agent 不可用时自动转本地，状态区显示原因。[示例布局与导出](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-sample-layout.png)上传框支持拖入视频，或拖入 PNG 与内参文件，并显示文件大小、分辨率及可读时长。顶部「操作引导」可重新打开三步提示。本地任务展示解码、前景、几何、时序及按需导出的进度，运行中可取消。正在运行的 Agent 会话通过宿主停止。3D 图例可点「这是什么？」查看。空格播放或暂停，左右键逐帧，R 复位视角。

[初次使用](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-onboarding.png) · [深色预览](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-dark.png) · [统一分数曲线](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-score.png)

### 查看 3D 轨迹

工作台默认打开「3D 视图」的世界系。青线和小点是根据静态背景估计的机位，橙色虚线是人物骨盆路径。切到「相机相对人物」后，骨盆固定在原点，人物运动也会表现为相机相对运动。视锥使用相应坐标系的四元数。世界系底部曲线显示机位相对首帧的位移和仰角，骨盆系显示距离骨盆的距离和仰角。

左键拖动旋转，滚轮缩放，右键或中键拖动平移。双击复位，点轨迹小点或诊断中的跳变帧可同步选时。「俯视图」用同一坐标系展示。诊断面板显示背景特征、遮罩、残差、单向速度和同采样率的高频对照。世界系不可解时显示低可信，工作台自动显示「相机相对人物」，并保留该模式的导出。

| 片段／对照帧（从 0 编号） | 世界系与骨盆系机位幅度 | 同一帧截图 |
|---|---:|---|
| `02_rocky_dock` · 100 | 世界不可解／12.61 m，比值不可计算 | [仅相对人物，附原因](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-primary-rocky-relative.png) |
| `04_lalaland_pier` · 153 | 2.29／7.46 m（30.7%） | [世界](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-primary-pier-world.png) · [骨盆](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-primary-pier-relative.png) |

Rocky 码头第 1–85 帧缺少连续的地面平移约束。背景并非静止，但无法从该片确定平移幅度。La La Land 栈桥人物与镜头接近约 2.33 m，背景模型估计机位沿初始光轴后移约 2.25 m，横向摆幅约 0.21 m。两件固定背景物在前 100 帧的图像尺度均减小。[背景证据、残差和跳变逐帧记录](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/world-track-results.md)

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

视频输入使用 `--video /path/shot.mp4`，可与 `--intrinsics` 同用。内参包括像素尺寸、`fx/fy/cx/cy` 和 `fps`。`primary_output` 将 `world` 标为主输出，包含米制机位、`wxyz` 四元数和人物轨迹。首帧可靠骨盆锚定原点，其水平前向为 −Y。两套坐标都采用 Blender Z 向上、相机局部 −Z 朝前。世界系证据不足时，`status` 为 `unobservable`，路径为 `null`。`subject_relative` 说明历史 `frames` 的任务验收与重拍用途，以每帧骨盆为原点。

标定输入默认使用 `views-review`，结合人体地标与背景的完整旋转估计朝向，以动态头胸目标作弱约束。地面几何和足部接触提供米制尺度证据。无内参视频默认使用 `movie`。地标模型在程序化人形上训练。标定帧的默认身高为 1.65 m，可用 `--subject-height` 覆盖。

CPU 容器可在构建完成后断网运行：

```bash
docker build -t camera-trajectory-cpu tools
docker run --rm --network none -v /path/job:/job camera-trajectory-cpu \
  --images /job/images --intrinsics /job/intrinsics.json --out /job/trajectory.json
```

## 指标

冻结版只在 holdout-v5 上验收一次，两条路径用同批 40 段、各 5,000 帧。数据覆盖 24–85 mm 七档固定焦距，CPU 绑单逻辑核，OpenCV 单线程。

| 入口 | 段数 | ATE cm | RotErr ° | RPE | CPU ms/帧 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 正式入口 · PNG + 内参 (`views-review`) | 40 | 33.94 | 6.67 | 4.96 | 9.13 |
| 视频入口 · 无内参 MP4 (`movie`) | 40 | 86.84 | 11.44 | 10.57 | 10.13 |

正式入口的 ATE 未达到 20 cm 目标。 视频通过地面消失线尝试估计焦距与主点，证据不足时使用 35 mm 等效焦距和画面中心。自检卡片显示估计可信度与回退状态。[焦距自检截图](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/workbench-lens.png) · [逐类结果](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/holdout-v5-results.md)

## 局限

- 建筑消失线与独立身高校验在 20 段训练折上的采纳仍为 6/20，ATE 仍为 64.36 cm，保留原门控。历史 v5 视频入口 33/40 段回退 35mm。[焦距对照](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/lens-structure-results.md)

- 十段真片的地面证据均未达到最终焦距门控，逐帧轨迹沿用 35 mm 基线。变焦距合成训练折观察到改善，真实影片精度改善仍需验证。
- 同动四段未对齐位置 RMSE 均值为正式入口 132.59 cm、视频入口 189.46 cm。精确米制用途优先用标定帧序列并核对关键构图。
- 完全遮挡误报为正式入口 3/210、视频入口 4/210。遮挡期间尺度和轨迹可能漂移。

[十段真片逐项复核](https://github.com/Prism-Shadow/penguin-harness-apps/blob/feat/camera-trajectory/plugins/camera-trajectory/docs/movie-lens-results.md) · [原片与 Blender 代理的历史对照](docs/film-preview.jpg)
