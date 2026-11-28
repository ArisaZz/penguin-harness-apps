import { button, field, hint, node, t } from "./desk-kit.js";
import { evolutionPanel } from "./evolution.js";
import { trajectoryView } from "./trajectory-view.js";
import {
  unavailableWorld,
  worldDiagnostics,
  worldPreview,
} from "./world-view.js";

const title = t("Camera Trajectory", "相机轨迹反求");
document.title = title;

const phases = {
  queued: t("Queued", "排队中"),
  tracking: t("Tracking on CPU", "正在用 CPU 反求"),
  "agent-running": t("Agent is running", "Agent 正在运行"),
  checking: t("Checking trajectory", "正在校验轨迹"),
  exporting: t("Building Blender file", "正在生成 Blender 文件"),
  completed: t("Ready", "可下载"),
  cancelled: t("Cancelled", "已取消"),
  failed: t("Failed", "失败"),
};
const errors = {
  job_cancelled: t(
    "The job was cancelled. Select or upload a clip to start again.",
    "任务已取消。可重新选择或上传片段再试。",
  ),
  cannot_cancel: t(
    "The job has already ended or is running in an Agent session.",
    "任务已结束，或正在 Agent 会话中运行。",
  ),
  example_missing: t(
    "The built-in clip could not load. Choose a local video or try again.",
    "内置片段加载失败。可以重试或选择本地视频。",
  ),
  network: t(
    "The workbench connection was interrupted. Check the server and retry.",
    "工作台连接中断。请检查服务端后重试。",
  ),
  select_video: t("Choose a video first.", "请先选择一段视频。"),
  file_too_large: t("The upload limit is 48 MiB.", "上传上限为 48 MiB。"),
  unsupported_container: t(
    "Choose an MP4, MOV, or WebM video.",
    "请选择 MP4、MOV 或 WebM 视频。",
  ),
  invalid_sequence: t(
    "Choose 2–3,000 PNG frames and a valid intrinsics.json.",
    "请选择 2–3,000 张 PNG 和有效的 intrinsics.json。",
  ),
  invalid_png: t(
    "A PNG frame does not match the dimensions in intrinsics.json.",
    "有一帧 PNG 与 intrinsics.json 的尺寸不符。",
  ),
  sequence_too_large: t(
    "The PNG sequence limit is 1 GiB.",
    "PNG 序列总上限为 1 GiB。",
  ),
  invalid_height: t(
    "Enter a height between 0.5 and 2.5 m.",
    "请输入 0.5–2.5 米的主体身高。",
  ),
  clip_too_long: t(
    "Please use a clip of up to 3,000 frames.",
    "请使用不超过 3,000 帧的片段。",
  ),
  executable_missing: t(
    "Check the server’s Python or Blender path.",
    "请检查服务端的 Python 或 Blender 路径。",
  ),
  interrupted: t(
    "The workbench restarted. Upload the clip again to retry.",
    "工作台已重启。重新上传可再试一次。",
  ),
  queue_full: t(
    "The local worker is busy. Try when a job has finished.",
    "本地队列已满。已有任务完成后可再上传。",
  ),
  job_busy: t("Wait for this job to finish.", "请等待此任务完成。"),
  agent_timeout: t("The Agent session timed out.", "等待 Agent 会话超时。"),
  trajectory_missing: t(
    "The Agent did not produce a trajectory file.",
    "未找到有效的轨迹文件。",
  ),
  world_unobservable: t(
    "World motion is unobservable. Export Relative to subject for retargeting.",
    "世界系不可解。换人重拍可选「相机相对人物」导出。",
  ),
  invalid_blend_mode: t("Choose an export mode.", "请选择导出模式。"),
  blend_missing: t(
    "The Blender file was not created.",
    "未找到有效的 Blender 文件。",
  ),
  environment_unavailable: t(
    "Use a workbench installed from the plugin library.",
    "请从插件库安装工作台以使用一键准备。",
  ),
};

let jobs = [];
let selected = null;
let trajectory = null;
let worldData = null;
let worldMode = true;
let pelvisData = null;
let displayed = null;
let loaded = null;
let requestVersion = 0;
let maxUpload = 48 * 1024 * 1024;
let busy = false;
let historyRevision = "";
let metricsRevision = "";
let agentSource = null;
let agentWatched = null;
let runtime = null;
let checkingEnvironment = false;
let environmentPoll;
let previewIndex = -1;
let sequencePlayback;

const file = node("input", {
  type: "file",
  name: "movie",
  accept: "video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm",
});
const sourceType = node(
  "select",
  { name: "source" },
  node("option", { value: "video" }, t("Video", "视频")),
  node(
    "option",
    { value: "png" },
    t("PNG sequence + intrinsics", "PNG 序列 + 内参"),
  ),
);
const sequence = node("input", {
  type: "file",
  name: "sequence",
  accept: ".png,image/png",
  multiple: true,
});
const calibration = node("input", {
  type: "file",
  name: "intrinsics",
  accept: ".json,application/json",
});
const variant = node(
  "select",
  { name: "variant" },
  node(
    "option",
    { value: "views-review" },
    t("Calibrated · Dynamic rotation", "标定 · 动态朝向"),
  ),
  node(
    "option",
    { value: "views-metric" },
    t("Calibrated · Legacy comparison", "标定 · 历史对照"),
  ),
  node("option", { value: "movie" }, t("Movie tracking", "电影跟踪")),
);
const videoField = field(t("Video file", "视频文件"), file);
const sourceHint = hint("");
const fileInfo = node("p", { className: "camera-file-info", role: "status" });
const pngFields = node(
  "div",
  { hidden: true },
  field(
    t("PNG frames (sorted by filename)", "PNG 帧（按文件名排序）"),
    sequence,
  ),
  field("intrinsics.json", calibration),
  field(t("Tracking mode", "跟踪分支"), variant),
);
function changeSource() {
  const png = sourceType.value === "png";
  videoField.hidden = png;
  pngFields.hidden = !png;
  if (height.value === (png ? "1.74" : "1.65"))
    height.value = png ? "1.65" : "1.74";
  sourceHint.textContent = png
    ? t(
        "Formal input · Original frames and lens calibration give the most reliable metric scale.",
        "正式入口 · 原始帧加实测内参，适合需要米制精度的镜头。",
      )
    : t(
        "Convenience input · Open a video directly. Lens calibration is estimated, so scale can vary.",
        "便捷入口 · 直接使用视频，内参自动估计，米制尺度可能有偏差。",
      );
  void updateFileInfo();
}
sourceType.addEventListener("change", changeSource);
const height = node("input", {
  type: "number",
  name: "height",
  step: ".01",
  min: ".5",
  max: "2.5",
  value: "1.74",
});
const blend = node("input", { type: "checkbox", name: "blend" });
const exportModes = {
  world: t("World", "世界系"),
  subject: t("Relative to subject", "相机相对人物"),
};
const blendMode = node(
  "select",
  { name: "blendMode" },
  ...Object.entries(exportModes).map(([value, label]) =>
    node("option", { value }, label),
  ),
);
const blendModeField = field(
  t("Blender export mode", "Blender 导出模式"),
  blendMode,
);
blend.addEventListener("change", syncUploadControls);
const submit = node(
  "button",
  { className: "wb-primary", type: "submit", value: "local" },
  t("Track video", "反求轨迹"),
);
const submitAgent = node(
  "button",
  {
    type: "submit",
    value: "agent",
    title: t("Uses the Project’s configured model", "使用项目配置的模型"),
  },
  t("Run with Agent", "交给 Agent 运行"),
);
const status = node("p", { className: "camera-status", role: "status" });
const repair = button("", () => {});
repair.hidden = true;
const progressPanel = node("div", {
  className: "camera-job-progress",
  hidden: true,
});
const cancelJob = button(t("Cancel task", "取消任务"), async () => {
  if (!selected || cancelJob.disabled) return;
  const id = selected;
  cancelJob.disabled = true;
  try {
    await api("jobs/" + id + "/cancel", { method: "POST" });
    await refresh();
  } catch (error) {
    message(error.message, true);
  } finally {
    cancelJob.disabled = false;
  }
});
cancelJob.hidden = true;
const player = node("video", {
  controls: true,
  preload: "metadata",
  playsInline: true,
});
const sequencePreview = node("img", {
  hidden: true,
  alt: t("Source sequence frame", "原始序列帧"),
});
const sequenceSeek = node("input", {
  hidden: true,
  type: "range",
  min: "0",
  max: "0",
  value: "0",
  "aria-label": t("Sequence frame", "序列帧"),
});
sequenceSeek.addEventListener("input", draw);
const fallbackNotice = node("p", {
  className: "camera-status camera-fallback",
  role: "status",
  hidden: true,
});
const example = button(
  t("Try the sample clip", "用示例片段试试"),
  loadExample,
  true,
);
const empty = node(
  "div",
  { className: "camera-empty" },
  node("strong", {}, t("See how the camera moved", "看看镜头是怎么移动的")),
  node(
    "p",
    {},
    t(
      "Try a short synthetic orbit, or choose your own clip below.",
      "从一段合成环绕镜头开始，也可以在下方选择自己的片段。",
    ),
  ),
  example,
);
const filename = node("strong");
const timecode = node("small");
const history = node("ul", { className: "camera-history" });
const metrics = node("dl", { className: "camera-metrics" });
const quality = node("p", { className: "hint" });
const actions = node("div", { className: "camera-actions" });
const perspective = trajectoryView(seekFrame);
const plan = node("canvas", { className: "camera-plot", hidden: true });
const coordinateHelp = node("p", { className: "hint camera-coordinate-help" });
const selectWorld = button(t("World", "世界系"), () => showCoordinates(true));
const selectPelvis = button(exportModes.subject, () => showCoordinates(false));
const cameraPathKey = node("span");
const subjectPathKey = node("span");
const worldPathKey = node(
  "div",
  { className: "camera-plot-key camera-world-path-key" },
  cameraPathKey,
  subjectPathKey,
);
const worldTravel = node("p", { className: "hint camera-world-travel" });
const worldUnavailable = node("p", {
  className: "hint camera-world-unavailable",
  hidden: true,
  role: "status",
});
const angleKey = node("span");
const distanceKey = node("span");
const worldCheck = worldDiagnostics(seekFrame);
const worldLegend = node(
  "li",
  {},
  t(
    "┄ Orange dashed line · Subject’s pelvis path",
    "┄ 橙色虚线 · 人物骨盆路径",
  ),
);
function showCoordinates(world) {
  worldMode = world;
  selectWorld.setAttribute("aria-pressed", String(world));
  selectPelvis.setAttribute("aria-pressed", String(!world));
  worldLegend.hidden = !world;
  worldPathKey.hidden = worldTravel.hidden = !world || !worldData;
  if (world && worldData) {
    const { cameraTravel, subjectTravel, cameraNet, subjectNet } = worldData;
    cameraPathKey.textContent = t(
      `Camera ${cameraTravel.toFixed(2)} m`,
      `机位 ${cameraTravel.toFixed(2)} m`,
    );
    subjectPathKey.textContent = t(
      `Subject ${subjectTravel.toFixed(2)} m (dashed)`,
      `人物 ${subjectTravel.toFixed(2)} m（虚线）`,
    );
    const ratio =
      subjectTravel > 1e-6
        ? (cameraTravel / subjectTravel).toFixed(2) + "×"
        : t("subject did not translate", "人物位移为零");
    worldTravel.textContent = t(
      `Total distance ratio (camera ÷ subject): ${ratio} · start-to-end: ${cameraNet.toFixed(2)} / ${subjectNet.toFixed(2)} m`,
      `累计路程比（机位 ÷ 人物）${ratio} · 首尾净位移 ${cameraNet.toFixed(2)}／${subjectNet.toFixed(2)} m`,
    );
  }
  coordinateHelp.textContent = world
    ? t(
        "World: camera and subject move against the background.",
        "世界系 · 以背景为参考，同时显示机位与人物运动。",
      )
    : t(
        "Relative to subject · For task evaluation or retargeting to a virtual subject. The pelvis is the origin of each pose.",
        "相机相对人物 · 用于按任务口径验收或虚拟人物重拍。每帧以人物骨盆为原点。",
      );
  angleKey.textContent = world
    ? t("Camera elevation angle from start", "机位相对首帧的仰角")
    : t("Elevation relative to the pelvis", "相对骨盆仰角");
  distanceKey.textContent = world
    ? t("Camera displacement from start", "机位距首帧位移")
    : t("Distance to the pelvis", "相对骨盆距离");
  draw();
}
const show3d = button(t("3D view", "3D 视图"), () => showView(true));
const showTop = button(t("Top view", "俯视图"), () => showView(false));
const legend = node(
  "details",
  { className: "camera-view-legend" },
  node("summary", {}, t("What is this?", "这是什么？")),
  node(
    "ul",
    {},
    node(
      "li",
      {},
      t("△ Frustum · Direction the camera faces", "△ 视锥 · 镜头朝向"),
    ),
    node(
      "li",
      {},
      t("● Orange marker · Subject’s pelvis", "● 橙点 · 人物骨盆"),
    ),
    node(
      "li",
      {},
      t(
        "━ Cyan line · Camera path. Click a point to seek.",
        "━ 青色线 · 相机路径，点击圆点可跳帧。",
      ),
    ),
    worldLegend,
  ),
);
show3d.setAttribute("aria-pressed", "true");
showTop.setAttribute("aria-pressed", "false");

function showView(is3d) {
  show3d.setAttribute("aria-pressed", String(is3d));
  showTop.setAttribute("aria-pressed", String(!is3d));
  perspective.element.hidden = !is3d;
  legend.hidden = !is3d;
  plan.hidden = is3d;
  draw();
}
const curves = node("canvas", { className: "camera-plot short" });
const transcript = node("ol", { className: "camera-transcript", role: "log" });
plan.setAttribute(
  "aria-label",
  t("Camera trajectory viewed from above", "相机轨迹俯视图"),
);
curves.setAttribute(
  "aria-label",
  t("Elevation and distance over time", "随时间变化的仰角和距离"),
);
player.hidden = true;

const upload = node(
  "form",
  { className: "camera-upload" },
  field(t("Input", "输入格式"), sourceType),
  sourceHint,
  node(
    "div",
    { className: "camera-drop" },
    hint(
      t(
        "Drop a video or PNG frames with intrinsics here",
        "可拖入视频，或同时拖入 PNG 帧和内参文件",
      ),
    ),
    videoField,
    pngFields,
    fileInfo,
  ),
  field(t("Subject height (m)", "主体身高（米）"), height),
  node(
    "label",
    { className: "option" },
    blend,
    node("span", {}, t("Build .blend", "生成 .blend")),
  ),
  blendModeField,
  submit,
  submitAgent,
);
file.title = t(
  "Choose a video, or drop it into the upload area",
  "选择视频，或将视频拖到上传框",
);
height.title = t(
  "Use the actual height to set metric scale",
  "填写实际身高，用于估算米制尺度",
);
showTop.title = t("Switch to the overhead path", "从上方查看轨迹");
show3d.title = t(
  "Inspect position and camera orientation in 3D",
  "检查三维位置和镜头朝向",
);

function card(title, ...children) {
  return node(
    "section",
    { className: "camera-card" },
    node("h2", {}, title),
    ...children,
  );
}

const agentCard = card(t("Agent activity", "Agent 运行记录"), transcript);
agentCard.hidden = true;

const environmentChecks = node("ul", {
  className: "camera-environment-checks",
});
const environmentStatus = node("p", { className: "hint", role: "status" });
const checkEnvironment = button(
  t("Check again", "重新检查"),
  () => void refreshEnvironment(),
);
const prepareEnvironment = button(
  t("Set up environment", "一键准备环境"),
  () => void startEnvironmentSetup(),
  true,
);
prepareEnvironment.hidden = true;
const environmentCard = card(
  t("Environment check", "环境自检"),
  environmentChecks,
  environmentStatus,
  hint(
    t(
      "Set up once. Internet is used only to install Python dependencies. Local tracking runs offline.",
      "这一步只做一次，只在装依赖时联网。本地反求可离线运行。",
    ),
  ),
  node(
    "div",
    { className: "camera-actions" },
    checkEnvironment,
    prepareEnvironment,
  ),
);

const guideKey = "camera-trajectory.guide.dismissed";
let guideDismissed = false;
try {
  guideDismissed = localStorage.getItem(guideKey) === "1";
} catch {
  /* Sandboxed storage. */
}
const guide = node(
  "aside",
  { className: "camera-guide", hidden: guideDismissed },
  node(
    "ol",
    {},
    node(
      "li",
      {},
      node("strong", {}, t("Upload", "上传")),
      t("Use a video or a calibrated sequence.", "选视频或带内参的 PNG 序列。"),
    ),
    node(
      "li",
      {},
      node("strong", {}, t("Track", "反求")),
      t(
        "Enter the subject’s height and select Track.",
        "填写人物身高，点击「反求轨迹」。",
      ),
    ),
    node(
      "li",
      {},
      node("strong", {}, t("Preview and export", "预览／导出")),
      t(
        "Check the synchronized view and download the result.",
        "检查联动视图并下载轨迹。",
      ),
    ),
  ),
  button(t("Dismiss guide", "关闭引导"), () => {
    guide.hidden = true;
    try {
      localStorage.setItem(guideKey, "1");
    } catch {
      /* Sandboxed storage. */
    }
  }),
);

document.body.append(
  node(
    "main",
    { className: "camera-workspace" },
    node(
      "header",
      {},
      node("img", { src: "./icon.svg", alt: "" }),
      node(
        "div",
        { className: "camera-heading" },
        node("h1", {}, title),
        hint(
          t(
            "Three steps: Upload → Track → Preview or export",
            "三步走：上传 → 反求 → 预览／导出",
          ),
        ),
      ),
      button(t("Quick guide", "操作引导"), () => {
        guide.hidden = false;
      }),
    ),
    guide,
    node(
      "div",
      { className: "content camera-grid" },
      node(
        "div",
        { className: "camera-left" },
        node(
          "section",
          { className: "camera-card" },
          node(
            "div",
            { className: "camera-player" },
            empty,
            player,
            sequencePreview,
          ),
          sequenceSeek,
          node(
            "div",
            { className: "camera-caption", hidden: true },
            filename,
            timecode,
          ),
        ),
        card(
          t("Analyze a clip", "分析片段"),
          upload,
          status,
          fallbackNotice,
          repair,
          progressPanel,
          cancelJob,
        ),
        environmentCard,
        agentCard,
        card(t("History", "历史任务"), history),
      ),
      node(
        "div",
        { className: "camera-right" },
        card(
          t("Camera path", "相机轨迹"),
          node(
            "div",
            { className: "camera-view-switch" },
            node(
              "div",
              { role: "group", "aria-label": t("Coordinate system", "坐标系") },
              selectWorld,
              selectPelvis,
            ),
            node(
              "div",
              { role: "group", "aria-label": t("Projection", "投影方式") },
              show3d,
              showTop,
            ),
          ),
          coordinateHelp,
          worldUnavailable,
          legend,
          perspective.element,
          plan,
          worldPathKey,
          worldTravel,
          curves,
          node("div", { className: "camera-plot-key" }, angleKey, distanceKey),
          worldCheck.element,
        ),
        card(t("Checks and export", "自检与导出"), metrics, quality, actions),
      ),
    ),
    evolutionPanel(),
  ),
);

const caption = document.querySelector(".camera-caption");

async function api(route, options) {
  const response = await fetch("../api/" + route, options);
  const result = await response.json().catch(() => null);
  if (!response.ok)
    throw new Error(
      result?.error ?? (response.status === 413 ? "file_too_large" : "network"),
    );
  return result;
}

function message(value, error = false) {
  const environmentNeeded =
    error &&
    /executable_missing|ModuleNotFoundError|opencv_version|environment_/.test(
      value,
    );
  const inputFailed =
    error &&
    /invalid_|file_too_large|unsupported_container|clip_too_long|select_video|no readable stream|Unreadable image/.test(
      value,
    );
  const current =
    errors[value] ??
    (!error || !value
      ? value
      : environmentNeeded
        ? t(
            "The tracking tools could not start. Check Python, OpenCV or Blender below.",
            "本机工具启动失败。请在下方检查 Python、OpenCV 或 Blender。",
          )
        : inputFailed
          ? t(
              "The clip could not be decoded. Re-encode it as MP4 or choose a matching PNG sequence.",
              "片段无法解码。可转为 MP4，或换用尺寸匹配的 PNG 序列。",
            )
          : t(
              "The task could not finish. Try a shorter clip, or use local tracking if an Agent task failed.",
              "任务未能完成。可试较短的片段，或在 Agent 失败时改用本地反求。",
            ));
  if (status.textContent !== (current ?? ""))
    status.textContent = current ?? "";
  status.title = error ? String(value ?? "") : "";
  status.classList.toggle("error", error);
  repair.hidden = !error || value === "queue_full" || value === "cannot_cancel";
  repair.textContent = environmentNeeded
    ? t("Open environment check", "前往环境自检")
    : t("Back to input", "返回输入");
  repair.onclick = () => {
    const target = environmentNeeded ? environmentCard : upload;
    target.scrollIntoView({ block: "nearest" });
    (environmentNeeded ? checkEnvironment : sourceType).focus({
      preventScroll: true,
    });
    if (environmentNeeded) void refreshEnvironment();
  };
}

const stageNames = {
  decode: t("Decode", "解码"),
  foreground: t("Foreground", "前景"),
  geometry: t("Geometry", "几何"),
  temporal: t("Temporal fit", "时序"),
  export: t("Export", "导出"),
};
let stageRevision = "";
function renderProgress(job) {
  const running =
    job &&
    (job.canCancel ||
      ["queued", "tracking", "agent-running", "checking", "exporting"].includes(
        job.status,
      ) ||
      Object.values(job.blends ?? {}).includes("queued"));
  progressPanel.hidden = !running;
  cancelJob.hidden = !job?.canCancel;
  if (!running) return;
  const stages = !Object.values(job.blends ?? {}).some(
    (state) => state !== "absent",
  )
    ? Object.keys(stageNames).slice(0, 4)
    : Object.keys(stageNames);
  const key = JSON.stringify([job.id, job.status, job.progress, stages]);
  if (stageRevision === key) return;
  stageRevision = key;
  if (job.mode === "agent" && job.status !== "queued") {
    progressPanel.textContent = t(
      "Follow the tool events below. To stop a running Agent, open its host session.",
      "下方显示工具事件。要停止运行中的 Agent，请打开宿主会话。",
    );
    return;
  }
  progressPanel.replaceChildren(
    ...stages.map((stage) => {
      const value = job.progress?.[stage];
      const bar = node("progress", { max: 100 });
      bar.setAttribute("aria-label", stageNames[stage]);
      if (value !== null) bar.value = value ?? 0;
      return node(
        "div",
        { className: "camera-progress-row" },
        node("span", {}, stageNames[stage]),
        bar,
        node("span", {}, value == null ? "—" : `${value}%`),
      );
    }),
  );
}

let fileRevision = 0;
const sizeLabel = (bytes) => `${(bytes / 1048576).toFixed(2)} MiB`;
function pickFiles(input, list) {
  const transfer = new DataTransfer();
  for (const item of list) transfer.items.add(item);
  input.files = transfer.files;
}
async function updateFileInfo() {
  const revision = ++fileRevision;
  if (sourceType.value === "png") {
    const frames = [...sequence.files];
    const info = calibration.files[0];
    fileInfo.textContent =
      frames.length || info
        ? [
            t(`${frames.length} PNG frames`, `${frames.length} 张 PNG`),
            sizeLabel(frames.reduce((sum, item) => sum + item.size, 0)),
            info?.name ?? t("Add intrinsics.json", "请添加内参 JSON"),
          ].join(" · ")
        : "";
    if (info)
      try {
        const { width, height, fps } = JSON.parse(await info.text());
        if (
          revision === fileRevision &&
          [width, height, fps].every(Number.isFinite)
        )
          fileInfo.textContent += ` · ${width} × ${height} · ${fps} fps`;
      } catch {
        /* Upload validation reports invalid JSON. */
      }
    return;
  }
  const selectedFile = file.files[0];
  fileInfo.textContent = selectedFile
    ? `${selectedFile.name} · ${sizeLabel(selectedFile.size)}`
    : "";
  if (!selectedFile) return;
  const media = document.createElement("video");
  const url = URL.createObjectURL(selectedFile);
  const cleanup = () => {
    URL.revokeObjectURL(url);
    media.removeAttribute("src");
    media.load();
  };
  media.preload = "metadata";
  media.addEventListener(
    "loadedmetadata",
    () => {
      if (revision === fileRevision)
        fileInfo.textContent +=
          ` · ${media.videoWidth} × ${media.videoHeight}` +
          (Number.isFinite(media.duration)
            ? ` · ${media.duration.toFixed(1)} s`
            : "");
      cleanup();
    },
    { once: true },
  );
  media.addEventListener("error", cleanup, { once: true });
  media.src = url;
}

async function loadExample() {
  if (busy || example.disabled) return;
  example.disabled = true;
  try {
    const response = await fetch("./example.mp4.b64");
    if (!response.ok) throw new Error("example_missing");
    const bytes = Uint8Array.from(atob(await response.text()), (char) =>
      char.charCodeAt(0),
    );
    pickFiles(file, [
      new File([bytes], "example-orbit.mp4", { type: "video/mp4" }),
    ]);
    sourceType.value = "video";
    height.value = "1.65";
    changeSource();
    height.value = "1.65";
    if (!submit.disabled) await submitInput("local", false);
    else message("executable_missing", true);
  } catch {
    message("example_missing", true);
  } finally {
    example.disabled = false;
  }
}

for (const input of [file, sequence, calibration])
  input.addEventListener("change", () => void updateFileInfo());
const dropArea = upload.querySelector(".camera-drop");
dropArea.addEventListener("dragover", (event) => {
  event.preventDefault();
  if (!busy) dropArea.classList.add("dragging");
});
dropArea.addEventListener("dragleave", (event) => {
  if (!dropArea.contains(event.relatedTarget))
    dropArea.classList.remove("dragging");
});
dropArea.addEventListener("drop", (event) => {
  event.preventDefault();
  dropArea.classList.remove("dragging");
  if (busy) return;
  const files = [...event.dataTransfer.files];
  const frames = files.filter((item) => /\.png$/i.test(item.name));
  const settings = files.filter((item) => /\.json$/i.test(item.name));
  if (files.length === 1 && /\.(mp4|mov|webm)$/i.test(files[0].name)) {
    pickFiles(file, files);
    sourceType.value = "video";
  } else if (
    files.length === frames.length + settings.length &&
    settings.length <= 1 &&
    files.length
  ) {
    if (frames.length) pickFiles(sequence, frames);
    if (settings.length) pickFiles(calibration, settings);
    sourceType.value = "png";
  } else {
    return message("unsupported_container", true);
  }
  changeSource();
  message("");
});

function syncUploadControls() {
  const disabled = busy || (!!runtime && !runtime.python.ready);
  submit.disabled = disabled;
  submitAgent.disabled = disabled;
  blend.disabled = !runtime?.blender.version;
  if (blend.disabled) blend.checked = false;
  blendModeField.hidden = !blend.checked;
  blendMode.disabled = !blend.checked || busy;
}

function renderEnvironment() {
  const { python, blender, preparation, canPrepare } = runtime;
  const missing = t("Unavailable", "不可用");
  const version = (value) => value || missing;
  environmentChecks.replaceChildren(
    node(
      "li",
      {},
      `Python · ${version(python.version)} · ${python.executable}`,
    ),
    node("li", {}, `numpy · ${version(python.modules?.numpy?.version)}`),
    node(
      "li",
      {},
      `cv2 · ${version(python.modules?.cv2?.version)}`,
      python.modules?.cv2?.error === "opencv_version"
        ? t(" · Requires ≥ 4.10", " · 需要 ≥ 4.10")
        : "",
    ),

    node(
      "li",
      {},
      `Blender · ${version(blender.version)} · ${blender.executable}`,
    ),
  );
  const guidance = [];
  const steps = {
    checking: t("Checking Python…", "正在检查 Python…"),
    creating: t(
      "Creating a project virtual environment…",
      "正在创建项目虚拟环境…",
    ),
    installing: t("Installing Python dependencies…", "正在安装 Python 依赖…"),
    verifying: t("Verifying Python imports…", "正在验证 Python 导入…"),
    saving: t("Saving the project interpreter…", "正在保存项目解释器…"),
  };
  const failures = {
    python_missing: t(
      "Install Python 3.10 or newer, or correct PENGUIN_CAMERA_PYTHON on the server, then check again.",
      "请在服务端安装 Python 3.10 或更高版本，或修正 PENGUIN_CAMERA_PYTHON，再点「重新检查」。",
    ),
    venv_failed: t(
      "Virtual environment creation failed. Install venv support for the server’s Python, then try again.",
      "虚拟环境创建失败。请为服务端 Python 安装 venv 支持，再点「一键准备环境」。",
    ),
    install_failed: t(
      "Dependency installation failed. Check the server’s package index, connection and Python version, then try again.",
      "依赖安装失败。请检查服务端包索引、网络和 Python 版本，再点「一键准备环境」。",
    ),
    imports_failed: t(
      "The installed modules did not import. Check the server’s Python and native runtime, then try again.",
      "已安装的模块导入失败。请检查服务端的 Python 和系统运行库，再点「一键准备环境」。",
    ),
    configuration_failed: t(
      "The project environment could not be saved. Check the server’s data directory permissions, then try again.",
      "未能保存项目环境。请检查服务端数据目录权限，再点「一键准备环境」。",
    ),
  };
  if (preparation?.status === "preparing") {
    guidance.push(steps[preparation.step]);
  } else if (preparation?.status === "failed") {
    guidance.push(failures[preparation.error]);
  } else if (python.error) {
    guidance.push(failures.python_missing);
  } else if (python.ready) {
    guidance.push(
      python.installer
        ? t(
            `Project environment ready · ${python.installer}`,
            `项目环境已就绪 · ${python.installer}`,
          )
        : t("Python dependencies are ready.", "Python 依赖已就绪。"),
    );
  } else if (canPrepare) {
    guidance.push(
      t(
        "Select Set up environment to install the missing Python dependencies.",
        "点击「一键准备环境」安装缺少的 Python 依赖。",
      ),
    );
  } else {
    guidance.push(errors.environment_unavailable);
  }
  if (!blender.version)
    guidance.push(
      t(
        "Blender is unavailable. Install Blender 5.3 on the server (4.2 and 4.5 LTS also work). Put blender-5.3 or blender on PATH, or set PENGUIN_CAMERA_BLENDER to the executable's absolute path. Restart the service after changing its environment, then select Check again. JSON export is still available.",
        "未找到可用的 Blender。请在服务端安装 Blender 5.3，也兼容 4.2 和 4.5 LTS。Windows 会检查 Program Files 默认安装目录。将 blender-5.3 或 blender 加入 PATH，或设置 PENGUIN_CAMERA_BLENDER 为可执行文件的绝对路径。修改服务端环境后重启服务，再点「重新检查」。仍可导出轨迹 JSON。",
      ),
    );
  environmentStatus.textContent = guidance.join(" ");
  prepareEnvironment.hidden = !canPrepare || python.ready;
  prepareEnvironment.disabled = preparation?.status === "preparing";
  syncUploadControls();
}

async function refreshEnvironment() {
  if (checkingEnvironment) return;
  checkingEnvironment = true;
  clearTimeout(environmentPoll);
  checkEnvironment.disabled = true;
  try {
    runtime = await api("environment");
    renderEnvironment();
    render();
    if (runtime.preparation?.status === "preparing")
      environmentPoll = setTimeout(() => void refreshEnvironment(), 800);
  } catch {
    environmentStatus.textContent = t(
      "Environment check failed. Select Check again.",
      "无法读取环境自检结果。请点「重新检查」。",
    );
    prepareEnvironment.disabled = false;
  } finally {
    checkingEnvironment = false;
    checkEnvironment.disabled = false;
  }
}

async function startEnvironmentSetup() {
  prepareEnvironment.disabled = true;
  try {
    await api("environment/prepare", { method: "POST" });
    environmentStatus.textContent = t(
      "Preparing the project environment…",
      "正在准备项目环境…",
    );
    await refreshEnvironment();
  } catch (error) {
    environmentStatus.textContent =
      errors[error.message] ||
      t("Setup could not start. Try again.", "无法启动环境准备。请重试。");
    prepareEnvironment.disabled = false;
  }
}

upload.addEventListener("submit", (event) => {
  event.preventDefault();
  void submitInput(
    event.submitter === submitAgent ? "agent" : "local",
    blend.checked,
  );
});

async function submitInput(mode, exportBlend) {
  if (busy) return;
  const movie = file.files?.[0];
  const png = sourceType.value === "png";
  const frames = png
    ? [...sequence.files].sort((a, b) =>
        a.name.localeCompare(b.name, "en", { numeric: true }),
      )
    : [];
  const intrinsics = calibration.files?.[0];
  if (png && (frames.length < 2 || frames.length > 3000 || !intrinsics))
    return message("invalid_sequence", true);
  if (!png && !movie) return message("select_video", true);
  if (!png && movie.size > maxUpload) return message("file_too_large", true);
  busy = true;
  syncUploadControls();
  message(t("Uploading to this workbench…", "正在上传至本机工作台…"));
  try {
    const query = new URLSearchParams({
      name: png ? frames[0].name + " … " + frames.at(-1).name : movie.name,
      height: height.value,
      blend: exportBlend ? "1" : "0",
      blendMode: exportBlend ? blendMode.value : "world",
      mode,
    });
    const headers = { "content-type": "application/octet-stream" };
    let job;
    if (png) {
      query.set("count", String(frames.length));
      query.set("variant", variant.value);
      const { id } = await api("sequences?" + query, {
        method: "POST",
        headers,
        body: intrinsics,
      });
      const base = "sequences/" + id;
      try {
        for (const [index, frame] of frames.entries()) {
          message(
            t(
              `Uploading PNG ${index + 1}/${frames.length}…`,
              `正在上传 PNG ${index + 1}/${frames.length}…`,
            ),
          );
          await api(base + "/" + index, {
            method: "PUT",
            headers,
            body: frame,
          });
        }
        job = await api(base, { method: "POST" });
      } catch (error) {
        await api(base, { method: "DELETE" }).catch(() => {});
        throw error;
      }
      sequence.value = calibration.value = "";
    } else {
      job = await api("jobs?" + query, {
        method: "POST",
        headers,
        body: movie,
      });
      file.value = "";
    }
    jobs = [job, ...jobs.filter((other) => other.id !== job.id)];
    void updateFileInfo();
    selected = job.id;
    render();
    await refresh();
  } catch (error) {
    message(
      error.message === "network"
        ? t(
            "The upload failed. Check the server connection.",
            "上传失败，请检查工作台连接。",
          )
        : error.message,
      true,
    );
  } finally {
    busy = false;
    syncUploadControls();
  }
}

function historyItem(job) {
  const b = button("", () => {
    selected = job.id;
    render();
  });
  b.setAttribute("aria-pressed", String(job.id === selected));
  b.dataset.jobId = job.id;
  b.append(
    node("strong", {}, job.name),
    node(
      "small",
      {},
      [
        job.mode === "agent" ? "Agent" : t("Local", "本地"),
        phases[job.status],
        new Date(job.createdAt).toLocaleString(),
      ].join(" · "),
    ),
  );
  return node("li", {}, b);
}

function link(label, id, artifact) {
  return node(
    "a",
    { href: "../api/jobs/" + id + "/" + artifact, download: "" },
    label,
  );
}

function displayMetrics(job) {
  const summary = job?.summary;
  metrics.replaceChildren();
  actions.replaceChildren();
  if (!summary) {
    quality.textContent = t(
      "Checks appear after tracking finishes.",
      "反求完成后显示自检指标。",
    );
    return;
  }
  const percent = (n) =>
    Number.isFinite(n) ? (100 * n).toFixed(0) + "%" : "—";
  const format = (n, amount, unit) =>
    Number.isFinite(n) ? n.toFixed(amount) + " " + unit : "—";
  for (const [label, value] of [
    [t("CPU per frame", "单帧 CPU"), format(summary.latency_ms, 2, "ms")],
    [
      t("Background residual", "背景模型残差"),
      format(summary.background_residual_px, 2, "px"),
    ],
    [t("Subject coverage", "主体观测覆盖"), percent(summary.subject_coverage)],
    [
      t("Rotation jitter", "旋转高频能量"),
      format(summary.rotation_high_frequency_deg2, 3, "°²"),
    ],
  ])
    metrics.append(
      node("div", {}, node("dt", {}, label), node("dd", {}, value)),
    );
  quality.textContent = summary.intrinsics.estimated
    ? t(
        "Estimated intrinsics · Metric scale uses the subject height.",
        "内参为估计值，米制尺度来自输入身高。",
      )
    : t(
        "Calibrated intrinsics · Metric scale uses the subject height.",
        "使用标定内参，米制尺度来自输入身高。",
      );
  if (summary.lens) {
    const lens = summary.lens;
    const automatic = lens.source === "ground-vanishing-points";
    for (const [label, value] of [
      [
        t("Equivalent focal length", "等效焦距"),
        format(lens.focal_mm_equivalent, 1, "mm"),
      ],
      [
        t("Focal estimate confidence", "焦距估计可信度"),
        percent(lens.confidence),
      ],
    ])
      metrics.append(
        node("div", {}, node("dt", {}, label), node("dd", {}, value)),
      );
    quality.textContent = automatic
      ? t(
          "Ground vanishing points agreed across sampled frames.",
          "抽样帧的地面消失点支持该焦距。",
        )
      : t(
          "Ground evidence was insufficient. Using the 35 mm default.",
          "地面证据不足，使用默认 35 mm。",
        );
    quality.textContent += lens.principal_point_estimated
      ? t(
          ` Principal point: ${lens.principal_x_px.toFixed(1)}, ${lens.principal_y_px.toFixed(1)} px.`,
          ` 主点估计为 ${lens.principal_x_px.toFixed(1)}、${lens.principal_y_px.toFixed(1)} px。`,
        )
      : t(" The principal point uses the image center.", " 主点取画面中心。");
    quality.title = t(
      "Confidence reflects agreement between vanishing-line samples.",
      "可信度表示消失线观测之间的一致程度。",
    );
  } else quality.removeAttribute("title");
  actions.append(
    link(t("Trajectory JSON", "轨迹 JSON"), job.id, "trajectory?download=1"),
    link(t("Blender script", "Blender 脚本"), job.id, "script"),
  );
  const all = job.blends ?? {};
  const exporting = Object.values(all).includes("queued");
  const worldAvailable =
    job.summary.world_status === "observable" ||
    (job.summary.world_status == null && Boolean(worldData));
  for (const [mode, label] of Object.entries(exportModes)) {
    if (mode === "world" && !worldAvailable) continue;
    const endpoint = `blend?mode=${mode}`;
    if (all[mode] === "available") {
      actions.append(
        link(
          t(`Download ${label} .blend`, `下载${label} .blend`),
          job.id,
          endpoint,
        ),
      );
      continue;
    }
    if (all[mode] === "queued") {
      actions.append(
        hint(t(`Building ${label} .blend…`, `正在生成${label} .blend…`)),
      );
      continue;
    }
    const exportButton = button(
      t(`Build ${label} .blend`, `生成${label} .blend`),
      async (event) => {
        const control = event.currentTarget;
        control.disabled = true;
        try {
          await api(`jobs/${job.id}/${endpoint}`, { method: "POST" });
          if (job.mode === "agent") agentWatched = null;
          await refresh();
        } catch (error) {
          message(error.message, true);
          control.disabled = !runtime?.blender.version;
        }
      },
    );
    exportButton.disabled = exporting || !runtime?.blender.version;
    actions.append(exportButton);
  }
}

function renderAgent(job) {
  const id = job?.agent ? job.id : null;
  if (id === agentWatched) return;
  agentSource?.close();
  agentWatched = id;
  agentCard.hidden = !id;
  transcript.replaceChildren();
  if (!id) return;
  const source = new EventSource("../api/jobs/" + id + "/agent-events");
  agentSource = source;
  source.onmessage = (message) => {
    const { events, done } = JSON.parse(message.data);
    const labels = {
      started: t("Session started", "会话已启动"),
      tool: t("Tool call", "调用工具"),
      toolFinished: t("Tool returned", "工具已返回"),
      finished: t("Session ended", "会话已结束"),
      answer: t("Result", "结果"),
      error: t("Session error", "会话错误"),
    };
    const atEnd =
      transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight <
      20;
    transcript.replaceChildren(
      ...events.map(({ kind, text }) => {
        const item = node(
          "li",
          {},
          [labels[kind], text].filter(Boolean).join(" · "),
        );
        item.dataset.kind = kind;
        return item;
      }),
    );
    if (atEnd) transcript.scrollTop = transcript.scrollHeight;
    if (done) {
      source.close();
      void refresh();
    }
  };
}

function failureText(failure) {
  const labels = {
    environment: t("Environment", "环境"),
    "agent-session": t("Agent session", "Agent 会话"),
    tracking: t("Tracking", "轨迹反求"),
    checking: t("Validation", "轨迹校验"),
    export: t("Blender export", "Blender 导出"),
  };
  return [
    labels[failure.stage],
    failure.exitCode == null
      ? null
      : t(`exit ${failure.exitCode}`, `退出码 ${failure.exitCode}`),
    failure.signal,
    errors[failure.detail] ?? failure.detail,
  ]
    .filter(Boolean)
    .join(" · ");
}

function render() {
  const job = jobs.find((entry) => entry.id === selected);
  const historyKey =
    selected +
    "/" +
    jobs.map((entry) => entry.id + ":" + entry.status).join(",");
  if (historyKey !== historyRevision) {
    historyRevision = historyKey;
    history.replaceChildren(...jobs.map(historyItem));
    if (!jobs.length)
      history.append(
        node("li", { className: "hint" }, t("No videos yet.", "暂无任务。")),
      );
  }
  if (displayed !== (job?.id ?? null)) {
    clearInterval(sequencePlayback);
    sequencePlayback = undefined;
    displayed = job?.id ?? null;
    trajectory = null;
    worldData = null;
    pelvisData = null;
    worldCheck.update(null);
    selectWorld.hidden = false;
    worldUnavailable.hidden = true;
    showCoordinates(true);
    loaded = null;
    requestVersion += 1;
    const png = job?.container === "png";
    player.hidden = !job || png;
    sequencePreview.hidden = !png;
    sequenceSeek.hidden = !png;
    sequenceSeek.value = "0";
    sequenceSeek.max = String(Math.max(0, (job?.frameCount ?? 1) - 1));
    previewIndex = -1;
    if (!png) sequencePreview.removeAttribute("src");
    empty.hidden = !!job;
    caption.hidden = !job;
    filename.textContent = job?.name ?? "";
    if (job && !png) player.src = "../api/jobs/" + job.id + "/video";
    else player.removeAttribute("src");
    draw();
  }
  if (!busy || job) {
    const notice = job?.error ?? job?.blendError;
    message(notice || phases[job?.status], !!notice);
    const details = job?.failure ?? job?.exportFailure;
    if (notice && details) status.textContent += " " + failureText(details);
    else if (notice && !errors[notice] && notice !== status.textContent)
      status.textContent += " " + notice;
  }
  fallbackNotice.hidden = !job?.agentFallback;
  fallbackNotice.textContent = job?.agentFallback
    ? t("Switched to local tracking. ", "已改用本地反求。") +
      failureText(job.agentFallback)
    : "";
  const metricsKey = [
    job?.id,
    job?.status,
    JSON.stringify(job?.blends),
    runtime?.blender?.version,
  ].join("/");
  if (metricsRevision !== metricsKey) {
    metricsRevision = metricsKey;
    displayMetrics(job);
  }
  renderProgress(job);
  renderAgent(job);
  if (job?.summary && loaded !== job.id) {
    loaded = job.id;
    const version = requestVersion;
    api("jobs/" + job.id + "/trajectory")
      .then((result) => {
        if (version !== requestVersion) return;
        trajectory = result;
        pelvisData = {
          frames: result.frames,
          jumps: result.world?.diagnostics?.root_jumps ?? [],
        };
        worldData = worldPreview(result);
        worldCheck.update(result);
        selectWorld.hidden = !worldData;
        worldUnavailable.hidden = Boolean(worldData);
        worldUnavailable.textContent = worldData
          ? ""
          : unavailableWorld(result);
        showCoordinates(Boolean(worldData));
        displayMetrics(job);
      })
      .catch(() => {
        if (version === requestVersion) loaded = null;
      });
  }
}

let refreshing = false;
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const response = await api("jobs");
    jobs = response.jobs;
    maxUpload = response.maxUpload;
    if (!jobs.some((job) => job.id === selected))
      selected = jobs[0]?.id ?? null;
    render();
  } catch {
    if (!busy) message("network", true);
  } finally {
    refreshing = false;
  }
}

function canvas(element) {
  const w = element.clientWidth,
    h = element.clientHeight;
  if (!w || !h) return null;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (
    element.width !== Math.round(w * dpr) ||
    element.height !== Math.round(h * dpr)
  ) {
    element.width = Math.round(w * dpr);
    element.height = Math.round(h * dpr);
  }
  const context = element.getContext("2d");
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, w, h);
  return { context, w, h, dpr };
}

function line(ctx, coordinates, breaks, color, width = 1.5) {
  ctx.beginPath();
  coordinates.forEach(([x, y], i) => {
    if (!i || breaks?.[i]) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function dot(ctx, x, y, color, radius) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

function grid(ctx, w, h) {
  for (const f of [0.2, 0.4, 0.6, 0.8]) {
    line(
      ctx,
      [
        [w * f, 0],
        [w * f, h],
      ],
      null,
      "#263841",
      1,
    );
    line(
      ctx,
      [
        [0, h * f],
        [w, h * f],
      ],
      null,
      "#263841",
      1,
    );
  }
}

const plotCache = new WeakMap();

function plot(element, data, build) {
  const surface = canvas(element);
  if (!surface) return null;
  const { context, w, h, dpr } = surface;
  let cached = plotCache.get(element);
  if (
    !cached ||
    cached.data !== data ||
    cached.w !== w ||
    cached.h !== h ||
    cached.dpr !== dpr
  ) {
    const layer = cached?.layer ?? document.createElement("canvas");
    layer.width = element.width;
    layer.height = element.height;
    const base = layer.getContext("2d");
    base.setTransform(dpr, 0, 0, dpr, 0, 0);
    grid(base, w, h);
    cached = {
      layer,
      w,
      h,
      dpr,
      data,
      geometry: data?.frames.length ? build(base, w, h, data) : null,
    };
    plotCache.set(element, cached);
  }
  context.drawImage(cached.layer, 0, 0, w, h);
  return { ...surface, geometry: cached.geometry };
}

function drawPlan(ctx, w, h, { frames, isWorld }) {
  const span = Math.max(
    1,
    ...frames.flatMap(({ position, subjectPosition }) =>
      (subjectPosition ? [position, subjectPosition] : [position]).map(
        ([x, y]) => Math.hypot(x, y),
      ),
    ),
  );
  const factor = (0.44 * Math.min(w, h)) / span;
  const project = ([x, y]) => [w * 0.5 + factor * x, h * 0.52 - factor * y];
  const points = frames.map((f) => project(f.position));
  const people = isWorld ? frames.map((f) => project(f.subjectPosition)) : null;
  const gaps = frames.map((f, i) => i > 0 && f.shot !== frames[i - 1].shot);
  line(ctx, points, gaps, "#65d5c0", 2.1);
  if (people) {
    ctx.setLineDash([4, 3]);
    line(ctx, people, gaps, "#efb776", 2.1);
    ctx.setLineDash([]);
  }
  dot(ctx, w * 0.5, h * 0.52, "#efb776", 4);
  ctx.fillStyle = "#a6bac6";
  ctx.font = "12px system-ui";
  ctx.fillText(
    isWorld ? t("World origin", "世界原点") : t("Pelvis", "骨盆"),
    w * 0.5 + 9,
    h * 0.52 + 5,
  );
  ctx.fillText(span.toFixed(1) + " m", 10, h - 11);
  return { points, people };
}

function drawCurves(ctx, w, h, { frames, isWorld, jumps }) {
  const origin = isWorld ? frames[0].position : [0, 0, 0];
  const positions = frames.map(({ position }) =>
    position.map((value, i) => value - origin[i]),
  );
  const elevations = positions.map(
    ([x, y, z]) => (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI,
  );
  const distances = positions.map((position) => Math.hypot(...position));
  const gaps = frames.map((f, i) => i > 0 && f.shot !== frames[i - 1].shot);
  for (const [data, color, dash] of [
    [elevations, "#87e7d9", []],
    [distances, "#ffd3a0", [5, 4]],
  ]) {
    const min = Math.min(...data);
    const max = Math.max(...data);
    ctx.setLineDash(dash);
    line(
      ctx,
      data.map((d, i) => [
        8 + ((w - 16) * i) / (data.length - 1),
        8 + (h - 22) * (max === min ? 0.5 : (max - d) / (max - min)),
      ]),
      gaps,
      color,
      1.6,
    );
  }
  ctx.setLineDash([]);
  for (const { frame } of jumps) {
    const x = 8 + ((w - 16) * frame) / (frames.length - 1);
    line(
      ctx,
      [
        [x, 0],
        [x, h - 12],
      ],
      null,
      "#f5ad6d",
      1.4,
    );
    dot(ctx, x, 5, "#f5ad6d", 3);
  }
  return { elevations, distances };
}

function seekFrame(index) {
  if (!trajectory) return;
  const i = Math.max(
    0,
    Math.min(trajectory.frames.length - 1, Math.round(index)),
  );
  if (sequenceSeek.hidden) player.currentTime = trajectory.frames[i].t;
  else sequenceSeek.value = String(i);
  draw();
}

function draw(videoTime) {
  const view = worldMode ? worldData : pelvisData;
  const top = plan.hidden ? null : plot(plan, view, drawPlan);
  const side = plot(curves, view, drawCurves);
  const fs = trajectory?.frames ?? [];
  const png = !sequenceSeek.hidden;
  const time = png
    ? Number(sequenceSeek.value) / (trajectory?.fps ?? 1)
    : typeof videoTime === "number"
      ? videoTime
      : player.currentTime;
  const duration = png
    ? trajectory
      ? (fs.length - 1) / trajectory.fps
      : NaN
    : player.duration;
  if (png && displayed && previewIndex !== Number(sequenceSeek.value)) {
    previewIndex = Number(sequenceSeek.value);
    sequencePreview.src =
      "../api/jobs/" + displayed + "/frame?index=" + previewIndex;
  }
  const index = fs.length
    ? Math.min(fs.length - 1, Math.round(time * trajectory.fps))
    : 0;
  perspective.setFrame(view, index, fs.length);
  if (displayed) {
    const format = (sec) =>
      Number.isFinite(sec) ? sec.toFixed(1) + " s" : "—";
    timecode.textContent = [format(time), format(duration)].join(" / ");
  }
  if (top?.geometry) {
    const ctx = top.context;
    const { points, people } = top.geometry;
    const [cx, cy] = points[index];
    if (people) dot(ctx, ...people[index], "#ffd09f", 4.5);
    dot(ctx, cx, cy, "#eefafa", 4.5);
    const [qw, qx, qy, qz] = view.frames[index].quaternion;
    line(
      ctx,
      [
        [cx, cy],
        [cx - 25 * (qx * qz + qy * qw), cy + 25 * (qy * qz - qx * qw)],
      ],
      null,
      "#eefafa",
      1.8,
    );
  }
  if (side?.geometry) {
    const {
      context: ctx,
      w,
      h,
      geometry: { elevations, distances },
    } = side;
    const x = 8 + ((w - 16) * index) / (fs.length - 1);
    line(
      ctx,
      [
        [x, 0],
        [x, h],
      ],
      null,
      "#cddde5",
      1,
    );
    ctx.fillStyle = "#b9cad2";
    ctx.font = "11px system-ui";
    ctx.fillText(
      elevations[index].toFixed(1) +
        "°  ·  " +
        distances[index].toFixed(2) +
        " m",
      9,
      h - 4,
    );
  }
}

for (const event of ["timeupdate", "seeked", "loadedmetadata"])
  player.addEventListener(event, draw);
if (typeof player.requestVideoFrameCallback === "function") {
  let videoFrame = 0;
  function onVideoFrame(_, { mediaTime }) {
    draw(mediaTime);
    videoFrame = player.paused
      ? 0
      : player.requestVideoFrameCallback(onVideoFrame);
  }
  player.addEventListener("play", () => {
    if (!videoFrame)
      videoFrame = player.requestVideoFrameCallback(onVideoFrame);
  });
  for (const event of ["pause", "emptied"])
    player.addEventListener(event, () => {
      if (videoFrame) player.cancelVideoFrameCallback(videoFrame);
      videoFrame = 0;
      draw();
    });
}
showCoordinates(true);
curves.addEventListener("pointerdown", (event) => {
  if (!trajectory) return;
  const t = Math.min(
    1,
    Math.max(0, (event.offsetX - 8) / Math.max(1, curves.clientWidth - 16)),
  );
  seekFrame(t * (trajectory.frames.length - 1));
});
const observer = new ResizeObserver(draw);
observer.observe(plan);
observer.observe(curves);
document.addEventListener("keydown", (event) => {
  if (
    !trajectory ||
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.target.closest?.(
      "input,select,textarea,button,a,summary,[contenteditable]",
    )
  )
    return;
  const png = !sequenceSeek.hidden;
  if (event.code === "Space") {
    if (event.repeat) return;
    if (png) {
      if (sequencePlayback) {
        clearInterval(sequencePlayback);
        sequencePlayback = undefined;
      } else {
        if (Number(sequenceSeek.value) === trajectory.frames.length - 1)
          seekFrame(0);
        sequencePlayback = setInterval(() => {
          seekFrame(Number(sequenceSeek.value) + 1);
          if (Number(sequenceSeek.value) === trajectory.frames.length - 1) {
            clearInterval(sequencePlayback);
            sequencePlayback = undefined;
          }
        }, 1000 / trajectory.fps);
      }
    } else if (player.paused) void player.play().catch(() => {});
    else player.pause();
  } else if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
    const index = png
      ? Number(sequenceSeek.value)
      : Math.round(player.currentTime * trajectory.fps);
    seekFrame(index + (event.key === "ArrowLeft" ? -1 : 1));
  } else if (event.key.toLowerCase() === "r") perspective.reset();
  else return;
  event.preventDefault();
});
changeSource();
void refreshEnvironment();
await refresh();
setInterval(() => {
  if (!document.hidden) void refresh();
}, 600);
