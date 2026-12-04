import { button, confirmAction, field, hint, node, t } from "./desk-kit.js";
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
  decoding: t("Decoding video", "正在提取视频帧"),
  tracking: t("Tracking on CPU", "正在用 CPU 反求"),
  checking: t("Checking trajectory", "正在校验轨迹"),
  estimating_pelvis: t(
    "Estimating camera pose relative to the pelvis",
    "正在求解相机相对骨盆的轨迹",
  ),
  exporting: t("Building Blender file", "正在生成 Blender 文件"),
  completed: t("Ready", "已完成"),
  cancelled: t("Cancelled", "已取消"),
  failed: t("Failed", "失败"),
};
const errors = {
  job_cancelled: t("The job was cancelled.", "任务已取消。"),
  cannot_cancel: t("The job has already ended.", "任务已结束。"),
  invalid_ground_calibration: t(
    "Check the ground dimensions and four corners.",
    "请检查地面尺寸和四个角点。",
  ),
  ground_rectangle_inconsistent: t(
    "The selected rectangle is inconsistent with the camera calibration.",
    "所选矩形与内参不一致，请核对四角顺序与边长。",
  ),
  invalid_intrinsics: t("Check the intrinsics JSON.", "请检查内参 JSON。"),
  invalid_video_size: t(
    "Choose a video up to 1 GiB.",
    "请选择不超过 1 GiB 的视频。",
  ),
  unsupported_video: t(
    "Choose an MP4, MOV or WebM file.",
    "请选择 MP4、MOV 或 WebM 视频。",
  ),
  video_intrinsics_size: t(
    "Use intrinsics for the displayed video dimensions.",
    "内参宽高须与视频正向显示时的原始尺寸一致。",
  ),
  video_too_long: t(
    "Choose a shot of up to 120 seconds.",
    "请选择不超过 120 秒的单镜头片段。",
  ),
  video_too_short: t(
    "The video must yield at least two frames at 25 fps.",
    "视频在 25 fps 下至少需有两帧。",
  ),
  video_decoder_missing: t(
    "Install FFmpeg and ffprobe on the server.",
    "请在服务器安装 FFmpeg 和 ffprobe。",
  ),
  video_decode_failed: t(
    "Unable to decode this video.",
    "视频解码失败，请检查视频文件。",
  ),
  video_stream_missing: t("No video stream was found.", "文件中没有视频画面。"),
  unsupported_video_dimensions: t(
    "Unsupported video dimensions.",
    "此视频的画面尺寸不受支持。",
  ),
  unsupported_video_rotation: t(
    "Export the video upright.",
    "请先将视频导出为正向画面。",
  ),
  sequence_too_large: t(
    "The extracted frames exceed 1 GiB. Use a shorter shot.",
    "解码后的帧超过 1 GiB，请缩短片段。",
  ),
  invalid_sequence: t(
    "Select 2 to 3,000 PNG frames from one shot.",
    "请选择同一镜头的 2 至 3000 帧 PNG。",
  ),
  invalid_png: t(
    "Choose valid PNG frames with matching dimensions.",
    "请选择尺寸一致的有效 PNG 帧。",
  ),
  queue_full: t(
    "The queue is full. Retry after a job finishes.",
    "任务队列已满，请稍后重试。",
  ),
  network: t(
    "The workbench connection was interrupted. Check the server and retry.",
    "工作台连接中断。请检查服务端后重试。",
  ),
  tracking_environment_unavailable: t(
    "Check the tracking environment before submitting.",
    "请先展开环境自检，修复当前输入所需的依赖。",
  ),
  export_script_missing: t(
    "Reinstall the workbench to restore blender_export.py.",
    "请重新安装工作台以恢复 blender_export.py。",
  ),
  executable_missing: t(
    "Check the Blender executable on the server.",
    "请检查服务端的 Blender 路径。",
  ),
  interrupted: t(
    "The task was interrupted by a workbench restart.",
    "工作台重启时任务已中断。",
  ),
  job_busy: t("Wait for this job to finish.", "请等待此任务完成。"),
  trajectory_missing: t(
    "The tracker produced no trajectory file.",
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
let historyRevision = "";
let deleting = null;
let metricsRevision = "";
let runtime = null;
let checkingEnvironment = false;
let previewIndex = -1;
let sequencePlayback;
let nativeFailed = false;
let presentedTime;

const exportModes = {
  world: t("World", "世界系"),
  subject: t("Relative to subject", "相机相对人物"),
};
const status = node("p", { className: "camera-status", role: "status" });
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
  controls: false,
  preload: "metadata",
  playsInline: true,
});
const sequencePreview = node("img", {
  hidden: true,
  alt: t("Source sequence frame", "原始序列帧"),
});
const sequenceSeek = node("input", {
  type: "range",
  min: "0",
  max: "0",
  value: "0",
});
sequenceSeek.setAttribute("aria-label", t("Playback frame", "回放帧"));
sequenceSeek.addEventListener("input", () =>
  seekFrame(Number(sequenceSeek.value)),
);
const sequenceToggle = button(t("Play", "播放"), togglePlayback);
sequenceToggle.className = "camera-play";
const previousFrame = button("‹", () => stepFrame(-1));
const nextFrame = button("›", () => stepFrame(1));
for (const [control, label] of [
  [previousFrame, t("Previous frame", "上一帧")],
  [nextFrame, t("Next frame", "下一帧")],
]) {
  control.setAttribute("aria-label", label);
  control.title = label;
}
const timecode = node("span", { className: "camera-time" });
const frameCounter = node("span", { className: "camera-frame" });
const sequenceControls = node(
  "div",
  { className: "camera-transport", hidden: true },
  node(
    "div",
    { className: "camera-transport-buttons" },
    sequenceToggle,
    previousFrame,
    nextFrame,
  ),
  sequenceSeek,
  node("div", { className: "camera-readout" }, timecode, frameCounter),
);
const previewNotice = node("p", {
  className: "hint camera-preview-notice",
  role: "status",
  hidden: true,
});
sequencePreview.addEventListener("load", () => {
  if (
    sequencePreview.hidden ||
    !sequencePreview.currentSrc ||
    sequencePreview.currentSrc !== sequencePreview.src
  )
    return;
  previewIndex = Number(
    new URL(sequencePreview.currentSrc).searchParams.get("index"),
  );
  previewNotice.hidden = !nativeFailed;
  if (nativeFailed)
    previewNotice.textContent = t(
      "Using decoded frames for playback.",
      "正在使用已解码的序列帧回放。",
    );
  draw();
});
sequencePreview.addEventListener("error", () => {
  if (sequencePreview.hidden || !sequencePreview.getAttribute("src")) return;
  stopSequence();
  previewNotice.hidden = false;
  previewNotice.textContent = t(
    "This frame could not be loaded.",
    "这帧画面未能加载。",
  );
});
player.addEventListener("error", () => {
  if (
    !player.error ||
    !displayed ||
    player.getAttribute("src") !== "../api/jobs/" + displayed + "/video"
  )
    return;
  nativeFailed = true;
  render();
});
const empty = node(
  "div",
  { className: "camera-empty" },
  t("No saved trajectory selected.", "尚未选择历史轨迹。"),
);
const filename = node("strong");
const clipMeta = node("span", { className: "camera-clip-meta" });
const recovery = node("div", { className: "camera-recovery" });
const history = node("ul", { className: "camera-history" });
const historyNotice = node("p", {
  className: "camera-history-notice",
  role: "status",
  hidden: true,
});
const metrics = node("dl", { className: "camera-metrics" });
const quality = node("p", { className: "hint" });
const actions = node("div", { className: "camera-actions" });
const perspective = trajectoryView(seekFrame);
const plan = node("canvas", { className: "camera-plot", hidden: true });
const pathHeading = node("h2");
const coordinateHelp = node("p", { className: "hint camera-coordinate-help" });
const selectWorld = button(t("World", "世界系"), () => showCoordinates(true));
const selectPelvis = button(exportModes.subject, () => showCoordinates(false));
const coordinateSwitch = node(
  "div",
  {
    role: "group",
    ariaLabel: t("Coordinate system", "坐标系"),
    hidden: true,
  },
  selectWorld,
  selectPelvis,
);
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
  pathHeading.textContent = world
    ? t("Camera path in the scene", "相机在场景中的轨迹")
    : t("Camera path relative to the pelvis", "相机相对骨盆的轨迹");
  selectWorld.setAttribute("aria-pressed", String(world));
  selectPelvis.setAttribute("aria-pressed", String(!world));
  worldLegend.hidden = !world || !worldData?.hasSubject;
  worldPathKey.hidden = worldTravel.hidden = !world || !worldData;
  if (world && worldData) {
    const { cameraTravel, subjectTravel, cameraNet, subjectNet, lengthUnit } =
      worldData;
    cameraPathKey.textContent = t(
      `Camera ${cameraTravel.toFixed(2)} ${lengthUnit}`,
      `机位 ${cameraTravel.toFixed(2)} ${lengthUnit}`,
    );
    subjectPathKey.textContent =
      subjectTravel == null
        ? t("Subject path unavailable", "人物世界路径不可用")
        : t(
            `Subject ${subjectTravel.toFixed(2)} m (dashed)`,
            `人物 ${subjectTravel.toFixed(2)} m（虚线）`,
          );
    const ratio =
      subjectTravel == null
        ? "—"
        : subjectTravel > 1e-6
          ? (cameraTravel / subjectTravel).toFixed(2) + "×"
          : t("subject did not translate", "人物位移为零");
    worldTravel.textContent = t(
      `Travel ratio (camera ÷ subject): ${ratio} · start-to-end: ${cameraNet.toFixed(2)} / ${subjectNet?.toFixed(2) ?? "—"} ${lengthUnit}`,
      `累计路程比（机位 ÷ 人物）${ratio} · 首尾净位移 ${cameraNet.toFixed(2)}／${subjectNet?.toFixed(2) ?? "—"} ${lengthUnit}`,
    );
  }
  pelvisLegend.hidden = world && !worldData?.hasSubject;
  coordinateHelp.textContent =
    world && trajectory?.world?.frame0_anchor?.origin === "initial_camera"
      ? t(
          "Scene motion from the first supported camera position. Units are shown with the path.",
          "场景机位 · 原点位于首个可跟踪的机位，距离单位见轨迹。",
        )
      : world
        ? t(
            "World: camera and subject move against the background.",
            "世界系 · 以背景为参考，同时显示机位与人物运动。",
          )
        : t(
            "This view holds the pelvis fixed. When the subject turns, even a stationary camera can trace an arc here.",
            "回放中人物骨盆固定。人物转身时，即使摄影机架在原地，图中的机位也会绕着人物移动。",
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
const pelvisLegend = node(
  "li",
  {},
  t("● Orange marker · Subject’s pelvis", "● 橙点 · 人物骨盆"),
);
const legend = node(
  "details",
  { className: "camera-view-legend" },
  node("summary", {}, t("Trajectory legend", "轨迹图例")),
  node(
    "ul",
    {},
    node(
      "li",
      {},
      t("△ Frustum · Direction the camera faces", "△ 视锥 · 镜头朝向"),
    ),
    pelvisLegend,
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
plan.setAttribute(
  "aria-label",
  t("Camera trajectory viewed from above", "相机轨迹俯视图"),
);
curves.setAttribute(
  "aria-label",
  t("Elevation and distance over time", "随时间变化的仰角和距离"),
);
player.hidden = true;

showTop.title = t("Switch to the overhead path", "从上方查看轨迹");
show3d.title = t(
  "Inspect position and camera orientation in 3D",
  "检查三维位置和镜头朝向",
);

const environmentChecks = node("ul", {
  className: "camera-environment-checks",
});
const environmentStatus = node("span", {
  className: "camera-environment-status",
  role: "status",
});
const checkEnvironment = button(
  t("Check again", "重新检查"),
  () => void refreshEnvironment(true),
);
const installNotice = node("p", {
  className: "hint",
  role: "status",
  hidden: true,
});
const installHint = hint(
  t(
    "Dependencies download into this workbench. Bundled files can be restored offline.",
    "依赖将下载到此工作台。随包脚本和权重可离线修复。",
  ),
);
let installationTimer;
let startingInstall = false;
const environmentCard = node(
  "details",
  { className: "camera-environment" },
  node("summary", {}, t("Environment check", "环境自检"), environmentStatus),
  node(
    "div",
    { className: "camera-card-body" },
    environmentChecks,
    installNotice,
    checkEnvironment,
  ),
);

const pngInput = node("input", {
  type: "file",
  accept: "image/png,.png",
  multiple: true,
});
const uploadStatus = node("p", { className: "hint", role: "status" });
const sourceInput = node(
  "select",
  {},
  node("option", { value: "video" }, t("Video", "视频")),
  node("option", { value: "png" }, t("PNG sequence", "PNG 序列")),
);
const videoInput = node("input", {
  type: "file",
  accept: ".mp4,.mov,.webm,video/mp4,video/quicktime,video/webm",
});
const videoField = field(t("Video file", "视频文件"), videoInput);
const pngField = field(t("PNG frames", "PNG 序列帧"), pngInput);
pngField.hidden = true;
const videoHint = hint(
  t(
    "MP4, MOV or WebM · One shot up to 120 s.",
    "MP4、MOV 或 WebM，单镜头最长 120 秒。",
  ),
);
sourceInput.addEventListener("change", () => {
  const video = sourceInput.value === "video";
  videoField.hidden = videoHint.hidden = !video;
  pngField.hidden = video;
  uploadStatus.textContent = "";
  updateEnvironmentState();
});
const submitSequence = button(t("Track camera", "反求轨迹"), async () => {
  const video = sourceInput.value === "video";
  const file = videoInput.files[0];
  const frames = Array.from(pngInput.files).sort(
    (a, b) =>
      a.name.localeCompare(b.name, "en", { numeric: true }) ||
      a.name.localeCompare(b.name, "en"),
  );
  if (video && !file) {
    uploadStatus.textContent = errors.unsupported_video;
    return;
  }
  if (!video && frames.length < 2) {
    uploadStatus.textContent = t(
      "Select at least two PNG frames.",
      "请选择至少两帧 PNG。",
    );
    return;
  }
  submitSequence.disabled = sourceInput.disabled = true;
  let endpoint;
  try {
    const base = video ? "videos" : "sequences";
    const query = new URLSearchParams(
      video
        ? { size: String(file.size), name: file.name }
        : { count: String(frames.length), name: frames[0].name },
    );
    const { id } = await api(base + "?" + query, { method: "POST" });
    endpoint = base + "/" + id;
    if (video) {
      const chunk = 4 * 1024 * 1024;
      for (let offset = 0; offset < file.size; offset += chunk) {
        uploadStatus.textContent =
          t("Uploading video", "正在上传视频") +
          " " +
          Math.floor((100 * offset) / file.size) +
          "%";
        await api(endpoint + "/" + offset, {
          method: "PUT",
          headers: { "content-type": "application/octet-stream" },
          body: file.slice(offset, offset + chunk),
        });
      }
    } else {
      for (const [i, frame] of frames.entries()) {
        uploadStatus.textContent =
          t("Uploading", "正在上传") + " " + (i + 1) + "/" + frames.length;
        await api(endpoint + "/" + i, {
          method: "PUT",
          headers: { "content-type": "image/png" },
          body: frame,
        });
      }
    }
    const job = await api(endpoint, { method: "POST" });
    endpoint = undefined;
    setFormOpen(false);
    selected = job.id;
    uploadStatus.textContent = "";
    await refresh(true);
  } catch (error) {
    if (endpoint)
      await api(endpoint, { method: "DELETE" }).catch(() => undefined);
    uploadStatus.textContent = errors[error.message] ?? error.message;
    if (error.message === "tracking_environment_unavailable") {
      environmentCard.open = true;
      await refreshEnvironment();
    }
  } finally {
    sourceInput.disabled = false;
    updateEnvironmentState();
  }
});
const sequenceCard = node(
  "section",
  {
    id: "camera-new-task",
    className: "camera-card camera-new-task",
    hidden: true,
  },
  node("h2", {}, t("New tracking job", "新建轨迹反求任务")),
  node(
    "div",
    { className: "camera-card-body camera-form" },
    field(t("Input type", "输入类型"), sourceInput),
    videoField,
    pngField,
    videoHint,
    submitSequence,
    uploadStatus,
    environmentCard,
  ),
);

const viewSwitch = node(
  "div",
  { className: "camera-view-switch" },
  coordinateSwitch,
  node(
    "div",
    { role: "group", ariaLabel: t("Projection", "投影方式") },
    show3d,
    showTop,
  ),
);
const playbackBody = node(
  "div",
  { className: "camera-panel-body" },
  perspective.element,
  plan,
);
const playbackNotice = node("p", {
  className: "hint camera-coordinate-help",
  role: "status",
  hidden: true,
});
const curveKey = node(
  "div",
  { className: "camera-plot-key" },
  angleKey,
  distanceKey,
);

const curvePanel = node(
  "details",
  { className: "camera-disclosure" },
  node("summary", {}, t("Trajectory curves", "轨迹曲线")),
  curveKey,
  curves,
);
const detailsPanel = node(
  "details",
  { className: "camera-disclosure" },
  node("summary", {}, t("Solver details", "求解详情")),
  metrics,
  quality,
  worldUnavailable,
  worldPathKey,
  worldTravel,
  worldCheck.element,
  coordinateHelp,
  legend,
  perspective.help,
);
const sourcePanel = node(
  "section",
  { className: "camera-preview-card" },
  node(
    "div",
    { className: "camera-panel-heading" },
    node("h2", {}, t("Source footage", "原片")),
  ),
  node("div", { className: "camera-player" }, empty, player, sequencePreview),
  previewNotice,
);
const pathPanel = node(
  "section",
  { className: "camera-path-card" },
  node("div", { className: "camera-panel-heading" }, pathHeading, viewSwitch),
  playbackNotice,
  playbackBody,
);
const panels = node(
  "div",
  { className: "camera-grid" },
  sourcePanel,
  pathPanel,
);
const sourceTab = button(t("Source footage", "原片"), () => switchPanel(false));
const pathTab = button(t("Trajectory", "轨迹"), () => switchPanel(true));
function switchPanel(path) {
  panels.dataset.active = path ? "path" : "source";
  sourceTab.setAttribute("aria-pressed", String(!path));
  pathTab.setAttribute("aria-pressed", String(path));
}
switchPanel(false);
const panelSwitch = node(
  "div",
  { className: "camera-mobile-switch", role: "group" },
  sourceTab,
  pathTab,
);
panelSwitch.setAttribute("aria-label", t("Playback view", "回放视图"));

function setPlaybackNotice(text) {
  if (playbackNotice.textContent !== text) playbackNotice.textContent = text;
  playbackNotice.hidden = !text;
  playbackBody.hidden = viewSwitch.hidden = Boolean(text);
  curvePanel.hidden = perspective.details.hidden = Boolean(text) || !trajectory;
}
const newTask = button(
  t("New task", "新建任务"),
  () => {
    setFormOpen(sequenceCard.hidden);
    if (!sequenceCard.hidden) sourceInput.focus();
  },
  true,
);
newTask.setAttribute("aria-label", t("New task", "新建任务"));
newTask.setAttribute("aria-controls", sequenceCard.id);
newTask.setAttribute("aria-expanded", "false");
function setFormOpen(open) {
  if (open && sequenceCard.hidden) void refreshEnvironment();
  sequenceCard.hidden = !open;
  newTask.setAttribute("aria-expanded", String(open));
}
const drawerTitle = t("Task history", "历史任务");
const closeHistory = button(t("Close", "关闭"), () => drawer.close());
const drawer = node(
  "dialog",
  { id: "camera-history", className: "camera-drawer" },
  node(
    "div",
    { className: "camera-drawer-header" },
    node("h2", { id: "camera-history-heading" }, drawerTitle),
    closeHistory,
  ),
  historyNotice,
  history,
);
drawer.setAttribute("aria-labelledby", "camera-history-heading");
const openHistory = button(drawerTitle, () => {
  exportMenu.open = false;
  drawer.showModal();
  openHistory.setAttribute("aria-expanded", "true");
  drawer
    .querySelector('[aria-pressed="true"]')
    ?.scrollIntoView({ block: "nearest" });
});
openHistory.setAttribute("aria-haspopup", "dialog");
openHistory.setAttribute("aria-controls", drawer.id);
openHistory.setAttribute("aria-expanded", "false");
drawer.addEventListener("close", () => {
  openHistory.setAttribute("aria-expanded", "false");
  openHistory.focus();
});
drawer.addEventListener("click", (event) => {
  if (event.target !== drawer) return;
  const box = drawer.getBoundingClientRect();
  if (
    event.clientX < box.left ||
    event.clientX > box.right ||
    event.clientY < box.top ||
    event.clientY > box.bottom
  )
    drawer.close();
});
const exportTrigger = node("summary", {}, t("Export", "导出"));
const exportMenu = node(
  "details",
  { className: "camera-export" },
  exportTrigger,
  node(
    "div",
    { className: "camera-export-menu" },
    actions,
    button(t("Environment check", "环境自检"), () => {
      exportMenu.open = false;
      setFormOpen(true);
      environmentCard.open = true;
      environmentCard.querySelector("summary").focus();
    }),
  ),
);
document.addEventListener("click", (event) => {
  if (exportMenu.open && !exportMenu.contains(event.target))
    exportMenu.open = false;
});
exportMenu.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    exportMenu.open = false;
    exportTrigger.focus();
  }
});
const caption = node(
  "div",
  { className: "camera-caption", hidden: true },
  node("div", { className: "camera-clip" }, filename, clipMeta),
  status,
  cancelJob,
  recovery,
);
const playback = node(
  "section",
  { className: "camera-playback camera-card", hidden: true },
  panelSwitch,
  panels,
  sequenceControls,
  perspective.details,
);
const experiments = node(
  "details",
  { className: "camera-disclosure" },
  node("summary", {}, t("Experiment history", "实验记录")),
);
experiments.addEventListener("toggle", () => {
  if (experiments.open && experiments.childElementCount === 1)
    experiments.append(evolutionPanel());
});
document.body.append(
  node(
    "main",
    { className: "camera-workspace" },
    node(
      "header",
      {},
      node("img", { src: "./icon.svg", alt: "" }),
      node("h1", {}, title),
      node(
        "div",
        { className: "camera-toolbar" },
        openHistory,
        exportMenu,
        newTask,
      ),
    ),
    sequenceCard,
    caption,
    progressPanel,
    playback,
    node(
      "div",
      { className: "camera-inspection" },
      curvePanel,
      detailsPanel,
      experiments,
    ),
  ),
  drawer,
);
async function api(route, options) {
  const response = await fetch("../api/" + route, options);
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error ?? "network");
  return result;
}

function message(value, error = false, details = null) {
  const current = details ? failureText(details) : (errors[value] ?? value);
  if (status.textContent !== (current ?? ""))
    status.textContent = current ?? "";
  if (error) caption.hidden = false;
  status.title = error ? String(value ?? "") : "";
  status.classList.toggle("error", error);
}

function renderProgress(job) {
  const solving =
    job?.status === "tracking" ||
    job?.status === "decoding" ||
    job?.status === "queued" ||
    job?.status === "checking" ||
    job?.status === "estimating_pelvis";
  const running =
    solving ||
    job?.subjectExport === "queued" ||
    Object.values(job?.blends ?? {}).includes("queued");
  progressPanel.hidden = !running;
  cancelJob.hidden = !job?.canCancel;
  if (!running) return;
  const value =
    solving || job.subjectExport === "queued"
      ? job.progress?.tracking
      : job.progress?.export;
  const label = solving
    ? phases[job.status]
    : job.subjectExport === "queued"
      ? t("Estimating pelvis", "正在估计骨盆")
      : t("Blender export", "Blender 导出");
  const bar = node("progress", { max: 100, "aria-label": label });
  if (value != null) bar.value = value;
  progressPanel.replaceChildren(
    node(
      "div",
      { className: "camera-progress-row" },
      node("span", {}, label),
      bar,
      node("span", {}, value == null ? "—" : value + "%"),
    ),
  );
}

const reinstallTools = t(
  "Reinstall the workbench to restore its tools and weights.",
  "请重新安装工作台，恢复随包提供的脚本和权重。",
);
const installPackages = t(
  "Install tools/requirements.txt in the selected Python environment.",
  "请在上方 Python 解释器对应的环境中安装 tools/requirements.txt。",
);
const installVideoTools = t(
  "Install FFmpeg and ffprobe on the server PATH.",
  "请安装 FFmpeg 和 ffprobe，并加入服务进程的 PATH。",
);
const environmentLabels = {
  python: [
    "Python",
    t(
      "Set PENGUIN_CAMERA_PYTHON to a working interpreter.",
      "请将 PENGUIN_CAMERA_PYTHON 指向可用的 Python 解释器。",
    ),
  ],
  numpy: ["NumPy", installPackages],
  opencv: ["OpenCV / PNG", installPackages],
  solver: [
    t("Tracking and validation scripts", "求解与校验脚本"),
    reinstallTools,
  ],
  models: [t("CPU model weights", "CPU 模型权重"), reinstallTools],
  decoder: [t("Video decoding script", "视频解码脚本"), reinstallTools],
  ffmpeg: ["FFmpeg", installVideoTools],
  ffprobe: ["ffprobe", installVideoTools],
  blender: [
    t("Blender (.blend export)", "Blender（导出 .blend）"),
    t(
      "Install Blender or set PENGUIN_CAMERA_BLENDER.",
      "请安装 Blender 或设置 PENGUIN_CAMERA_BLENDER。",
    ),
  ],
  exportScript: [
    t("Blender export script", "Blender 导出脚本"),
    errors.export_script_missing,
  ],
};
const checkLabels = {
  ok: t("Ready", "就绪"),
  warning: t("Version differs", "版本有差异"),
  error: t("Unavailable", "不可用"),
  skipped: t("Dependency unavailable", "前置依赖未就绪"),
};

const installGroups = {
  python: t("Install Python and tracking packages", "安装 Python 和反求依赖"),
  video: t("Install FFmpeg and ffprobe", "安装 FFmpeg 和 ffprobe"),
  blender: t("Install Blender", "安装 Blender"),
  tools: t("Restore bundled tools and weights", "修复脚本和模型权重"),
};
const installGroupFor = {
  python: "python",
  numpy: "python",
  opencv: "python",
  ffmpeg: "video",
  ffprobe: "video",
  blender: "blender",
  solver: "tools",
  decoder: "tools",
  models: "tools",
  exportScript: "tools",
};
const installSteps = {
  prepare: t("Preparing installation", "正在准备安装"),
  restore: t("Restoring bundled files", "正在恢复随包文件"),
  python: t("Preparing Python 3.11", "正在配置 Python 3.11"),
  packages: t("Installing NumPy and OpenCV", "正在安装 NumPy 和 OpenCV"),
  ffmpeg: t("Downloading FFmpeg", "正在下载 FFmpeg"),
  ffprobe: t("Downloading ffprobe", "正在下载 ffprobe"),
  blender: t("Downloading Blender", "正在下载 Blender"),
  extract: t("Unpacking Blender", "正在解压 Blender"),
  verify: t("Verifying installation", "正在验证安装"),
};
function showInstallation(state) {
  clearTimeout(installationTimer);
  installNotice.hidden = !state || state.state === "idle";
  if (installNotice.hidden) return;
  const group = installGroups[state.component];
  if (state.state === "running") {
    installNotice.textContent =
      installSteps[state.step] || installSteps.prepare;
    for (const b of environmentChecks.querySelectorAll("button"))
      b.disabled = true;
    installationTimer = setTimeout(pollInstallation, 1200);
  } else {
    installNotice.textContent =
      group +
      " · " +
      (state.state === "completed"
        ? t("Verified", "已通过验证")
        : t("Failed", "失败") + " · " + state.detail);
  }
}
async function pollInstallation() {
  try {
    const state = await api("environment/installation");
    if (state.state === "running") showInstallation(state);
    else await refreshEnvironment(true);
  } catch {
    installNotice.textContent = t(
      "Reconnecting to installation…",
      "正在重新连接安装任务…",
    );
    installationTimer = setTimeout(pollInstallation, 3000);
  }
}
async function installComponent(group) {
  if (startingInstall) return;
  startingInstall = true;
  for (const b of environmentChecks.querySelectorAll("button"))
    b.disabled = true;
  try {
    showInstallation(
      await api("environment/install/" + group, { method: "POST" }),
    );
  } catch (error) {
    await refreshEnvironment();
    if (runtime?.installation?.state !== "running") {
      installNotice.hidden = false;
      installNotice.textContent =
        error.message === "install_not_needed"
          ? t(
              "Check again for available installations.",
              "请重新检查可安装的缺项。",
            )
          : t(
              "Could not start installation. Check the connection and retry.",
              "未能启动安装，请检查连接后重试。",
            );
    }
  } finally {
    startingInstall = false;
  }
}

function updateEnvironmentState() {
  const ready = runtime?.ready[sourceInput.value];
  submitSequence.disabled =
    sourceInput.disabled || checkingEnvironment || !ready;
  if (checkingEnvironment) {
    environmentStatus.textContent = t("Checking…", "正在检查…");
  } else if (!runtime) {
    environmentStatus.textContent = t(
      "Check failed. Try again.",
      "检查失败，请重新检查。",
    );
  } else if (!ready) {
    environmentStatus.textContent =
      sourceInput.value === "video" && runtime.ready.png
        ? t("Video unavailable · PNG ready", "视频不可用 · PNG 可用")
        : t("Tracking unavailable", "当前输入无法反求");
  } else {
    const notes = [t("Tracking ready", "可反求")];
    if (!runtime.ready.blend)
      notes.push(t(".blend export unavailable", ".blend 导出不可用"));
    if (
      Object.values(runtime.checks).some((check) => check.status === "warning")
    )
      notes.push(t("Version differs", "版本有差异"));
    environmentStatus.textContent = notes.join(" · ");
  }
}

async function refreshEnvironment(force = false) {
  if (checkingEnvironment) return;
  checkingEnvironment = true;
  checkEnvironment.disabled = true;
  updateEnvironmentState();
  try {
    runtime = await api(force ? "environment?refresh=1" : "environment");
    const { checks } = runtime;
    const offered = new Set(runtime.installable);
    environmentChecks.replaceChildren(
      ...Object.entries(environmentLabels).map(([key, [label, fix]]) => {
        const { status, detail, expected } = checks[key];
        const text = [
          checkLabels[status],
          key === "models" && status === "ok"
            ? t(`${detail} models loaded`, `已加载 ${detail} 个模型`)
            : detail,
          expected && t("Tested version ", "已验证版本 ") + expected,
        ];
        if (key === "python" || key === "blender")
          text.push(runtime[key].executable);
        const group = installGroupFor[key];
        if (status === "error" && !runtime.installable.includes(group))
          text.push(fix);
        const install =
          status === "error" && offered.delete(group)
            ? button(installGroups[group], () => void installComponent(group))
            : null;
        return node(
          "li",
          {},
          node("strong", {}, label),
          " · " + text.filter(Boolean).join(" · "),
          install,
        );
      }),
    );
    if (runtime.installable.length) environmentChecks.after(installHint);
    else installHint.remove();
    showInstallation(runtime.installation);
    if (
      !runtime.ready[sourceInput.value] ||
      runtime.installation?.state === "running"
    )
      environmentCard.open = true;
  } catch {
    runtime = null;
    environmentChecks.replaceChildren();
  } finally {
    checkingEnvironment = false;
    checkEnvironment.disabled = false;
    updateEnvironmentState();
    render();
  }
}

async function deleteHistoryJob(job) {
  if (deleting || !job.canDelete) return;
  const confirmed = await confirmAction(
    t(
      `Permanently delete “${job.name}” and its saved media, trajectory and exports from this workbench?`,
      `永久删除「${job.name}」及工作台保存的输入素材、轨迹和导出文件？`,
    ),
    t("Delete task", "删除任务"),
  );
  if (!confirmed) return;
  deleting = job.id;
  historyNotice.hidden = true;
  render();
  try {
    await api("jobs/" + job.id, { method: "DELETE" }).catch((error) => {
      if (error.message !== "unknown_job") throw error;
    });
    const index = jobs.findIndex((entry) => entry.id === job.id);
    jobs = jobs.filter((entry) => entry.id !== job.id);
    if (selected === job.id)
      selected =
        jobs[Math.min(Math.max(0, index), jobs.length - 1)]?.id ?? null;
    if (!jobs.length) setFormOpen(true);
    historyNotice.textContent = t(
      `Deleted “${job.name}”.`,
      `已删除「${job.name}」。`,
    );
    historyNotice.classList.remove("error");
  } catch (error) {
    historyNotice.textContent =
      errors[error.message] ??
      t("Could not delete the task.", "删除任务失败。");
    historyNotice.classList.add("error");
  } finally {
    deleting = null;
    historyNotice.hidden = false;
    render();
    await refresh(true);
  }
}

function historyItem(job) {
  const b = button("", () => {
    drawer.close();
    setFormOpen(false);
    historyNotice.hidden = true;
    selected = job.id;
    render();
  });
  b.setAttribute("aria-pressed", String(job.id === selected));
  b.dataset.jobId = job.id;
  b.append(
    node("strong", { id: "task-name-" + job.id }, job.name),
    node(
      "small",
      {},
      [phases[job.status], new Date(job.createdAt).toLocaleString()].join(
        " · ",
      ),
    ),
  );
  const remove = button(t("Delete", "删除"), () => deleteHistoryJob(job));
  remove.className = "camera-history-delete";
  remove.setAttribute("aria-describedby", "task-name-" + job.id);
  remove.disabled = !job.canDelete || deleting !== null;
  if (!job.canDelete) remove.title = errors.job_busy;
  const more = node("summary", {}, "⋯");
  more.setAttribute("aria-label", t("Task actions", "任务操作"));
  more.setAttribute("aria-describedby", "task-name-" + job.id);
  return node(
    "li",
    {},
    b,
    node(
      "details",
      { className: "camera-history-more", name: "history-actions" },
      more,
      remove,
    ),
  );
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
  recovery.replaceChildren();
  quality.removeAttribute("title");
  if (!summary) {
    actions.append(
      hint(
        t(
          "Downloads appear when a result is ready.",
          "任务生成结果后即可下载。",
        ),
      ),
    );
    if (
      ["pelvis", "fixed_ground", "subject_relative"].includes(job?.variant) &&
      ["cancelled", "failed"].includes(job.status)
    ) {
      recovery.append(
        button(t("Retry tracking", "重新反求"), async (event) => {
          const control = event.currentTarget;
          control.disabled = true;
          try {
            await api("jobs/" + job.id + "/retry", { method: "POST" });
            await refresh();
          } catch (error) {
            message(error.message, true);
            control.disabled = false;
          }
        }),
      );
    }
    quality.textContent = t(
      "Select a completed job to see its checks.",
      "选择已完成的历史任务查看自检指标。",
    );
    return;
  }
  const percent = (n) =>
    Number.isFinite(n) ? (100 * n).toFixed(0) + "%" : "—";
  const format = (n, amount, unit) =>
    Number.isFinite(n) ? n.toFixed(amount) + " " + unit : "—";
  const fixed = job.variant === "fixed_ground";
  for (const [label, value] of [
    [
      fixed
        ? t("Ground tracking CPU per frame", "地面求解每帧 CPU")
        : t("CPU per frame", "单帧 CPU"),
      format(summary.latency_ms, 2, "ms"),
    ],
    ...(Number.isFinite(summary.input_to_output_ms)
      ? [
          [
            fixed
              ? t("PNG to ground JSON per frame", "PNG 到地面 JSON 每帧耗时")
              : t("PNG to JSON per frame", "PNG 到 JSON 每帧耗时"),
            format(summary.input_to_output_ms, 2, "ms"),
          ],
        ]
      : []),
    [
      t("Background residual", "背景模型残差"),
      format(summary.background_residual_px, 2, "px"),
    ],
    ...(job.variant === "fixed_ground"
      ? [
          [
            t("Ground pose coverage", "地面位姿覆盖"),
            percent(summary.pose_coverage),
          ],
        ]
      : [
          [
            t("Subject coverage", "主体观测覆盖"),
            percent(summary.subject_coverage),
          ],
        ]),
    ...(summary.pelvis_scene_fusion
      ? [
          [
            t("Background rotation support", "背景转向参与帧数"),
            `${summary.pelvis_scene_fusion.background_frames} / ${summary.frames}`,
          ],
          [
            t("Floor-guided pelvis localization", "地面辅助骨盆定位帧数"),
            `${summary.pelvis_scene_fusion.ground_depth_frames} / ${summary.frames}`,
          ],
        ]
      : []),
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
  if (summary.scale_source === "fixed_anthropometric_prior")
    quality.textContent = summary.intrinsics.estimated
      ? t(
          "Assumed 60° field of view · Distances are approximate.",
          "长边视角按 60° 估算，机位距离为近似值。",
        )
      : t(
          "Calibrated intrinsics · Scale uses a fixed body-size prior.",
          "使用标定内参，米制尺度来自固定人体尺寸先验。",
        );
  if (summary.lens) {
    const lens = summary.lens;
    const supplied = lens.source === "supplied-focal";
    for (const [label, value] of [
      [
        t("Equivalent focal length", "等效焦距"),
        format(lens.focal_mm_equivalent, 1, "mm"),
      ],
      ...(supplied
        ? []
        : [
            [
              t("Focal estimate confidence", "焦距估计可信度"),
              percent(lens.confidence),
            ],
          ]),
    ])
      metrics.append(
        node("div", {}, node("dt", {}, label), node("dd", {}, value)),
      );
    const descriptions = {
      "ground-vanishing-points": t(
        "Ground vanishing points agreed across sampled frames.",
        "抽样帧的地面消失点支持该焦距。",
      ),
      "square-tile-grid": t(
        "Repeated square floor tiles support this focal length.",
        "抽样帧里重复的方形地砖支持该焦距。",
      ),
      "tile-lattice": t(
        "A common floor lattice explains several square tiles across sampled views.",
        "抽样帧里多个方格符合共享的透视地面网格。",
      ),
      "proxy-focal-prior": t(
        "A focal prior agreed across views and the rendered subject was verified.",
        "抽样帧的焦距先验一致，且已确认程序化人体。",
      ),
      "default-35mm": t(
        "Ground evidence was insufficient. Using the 35 mm default.",
        "地面证据不足，使用默认 35 mm。",
      ),
      "supplied-focal": t(
        "The supplied equivalent focal length was used.",
        "已使用输入的等效焦距。",
      ),
    };
    quality.textContent =
      descriptions[lens.source] ?? descriptions["default-35mm"];
    quality.textContent += lens.principal_point_estimated
      ? t(
          ` Principal point: ${lens.principal_x_px.toFixed(1)}, ${lens.principal_y_px.toFixed(1)} px.`,
          ` 主点估计为 ${lens.principal_x_px.toFixed(1)}、${lens.principal_y_px.toFixed(1)} px。`,
        )
      : t(" The principal point uses the image center.", " 主点取画面中心。");
    if (supplied) quality.removeAttribute("title");
    else
      quality.title = t(
        "Confidence reflects support across sampled frames for this estimate.",
        "可信度表示抽样帧对这次焦距估计的支持程度。",
      );
  } else quality.removeAttribute("title");
  if (fixed) {
    const texts =
      summary.world_status !== "observable"
        ? t("Floor registration unavailable.", "地面未能定位。")
        : summary.world_unit === "m"
          ? t(
              "Scale comes from the supplied ground measurement.",
              "米制尺度来自输入的地面尺寸。",
            )
          : t(
              "The floor is registered in relative units.",
              "地面已定位，距离采用相对单位。",
            );
    quality.textContent =
      texts +
      (summary.intrinsics.estimated
        ? t(" Intrinsics are estimated.", " 内参为估计值。")
        : "");
  }
  const subjectExports = node("div", { className: "camera-export-group" });
  const sceneExports = node("div", { className: "camera-export-group" });
  const primaryGroup = fixed ? sceneExports : subjectExports;
  primaryGroup.append(
    link(
      fixed
        ? t("Fixed-ground JSON", "固定地面 JSON")
        : job.variant === "subject_relative"
          ? t("Camera in pelvis JSON", "相机相对骨盆 JSON")
          : t("Trajectory JSON", "轨迹 JSON"),
      job.id,
      "trajectory?download=1",
    ),
  );
  if (fixed) {
    if (job.subjectExport === "available") {
      subjectExports.append(
        link(
          t("Camera in pelvis JSON", "相机相对骨盆 JSON"),
          job.id,
          "subject?download=1",
        ),
      );
    } else if (job.status === "completed" && job.subjectExport !== "queued") {
      const failed = job.subjectExport === "failed";
      if (failed) {
        const notice = hint(
          t("Pelvis trajectory unavailable.", "骨盆轨迹未生成。"),
        );
        if (job.subjectFailure) notice.title = failureText(job.subjectFailure);
        recovery.append(notice);
      }
      const secondary = button(
        failed
          ? t("Retry pelvis tracking", "重试骨盆求解")
          : t("Add pelvis trajectory to saved job", "补算历史任务的骨盆轨迹"),
        async () => {
          secondary.disabled = true;
          try {
            await api("jobs/" + job.id + "/subject", { method: "POST" });
            await refresh();
          } catch (error) {
            message(error.message, true);
            secondary.disabled = false;
          }
        },
      );
      secondary.disabled = job.canDelete === false;
      recovery.append(secondary);
    }
  }

  const all = job.blends ?? {};
  const exporting = Object.values(all).includes("queued");
  const worldAvailable =
    job.summary.world_status === "observable" ||
    (job.summary.world_status == null && Boolean(worldData));
  for (const [mode, standardLabel] of Object.entries(exportModes)) {
    if (fixed && mode === "subject" && job.subjectExport !== "available")
      continue;
    const label =
      fixed && mode === "world"
        ? t("Fixed ground", "固定地面系")
        : mode === "world" &&
            (job.summary.world_unit === "relative" || worldData?.relativeScale)
          ? t("World (relative scale)", "世界系（相对尺度）")
          : standardLabel;
    if (mode === "world" && !worldAvailable) continue;
    const group = mode === "subject" ? subjectExports : sceneExports;
    const endpoint = `blend?mode=${mode}`;
    if (all[mode] === "available") {
      group.append(
        link(
          t(`Download ${label} .blend`, `下载${label} .blend`),
          job.id,
          endpoint,
        ),
      );
      continue;
    }
    if (all[mode] === "queued") {
      group.append(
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
          await refresh();
        } catch (error) {
          message(error.message, true);
          control.disabled = !runtime?.ready.blend;
        }
      },
    );
    exportButton.disabled =
      job.subjectExport === "queued" || exporting || !runtime?.ready.blend;
    group.append(exportButton);
  }
  actions.append(
    subjectExports,
    sceneExports,
    link(t("Blender script", "Blender 脚本"), job.id, "script"),
  );
}

function failureText(failure) {
  const labels = {
    environment: t("Environment", "环境"),
    tracking: t("Tracking", "轨迹反求"),
    decoding: t("Video decoding", "视频解码"),
    checking: t("Validation", "轨迹校验"),
    export: t("Blender export", "Blender 导出"),
    pelvis: t("Pelvis tracking", "骨盆求解"),
  };
  return [
    labels[failure.stage],
    failure.exitCode == null
      ? null
      : t(`exit ${failure.exitCode}`, `退出码 ${failure.exitCode}`),
    failure.signal,
    failure.detail === "executable_missing" &&
    ["decoding", "tracking", "checking", "pelvis"].includes(failure.stage)
      ? t(
          "Check the Python executable on the server.",
          "请检查服务端的 Python 路径。",
        )
      : (errors[failure.detail] ?? failure.detail),
  ]
    .filter(Boolean)
    .join(" · ");
}

function render() {
  const job = jobs.find((entry) => entry.id === selected);
  const historyKey =
    selected +
    "/" +
    deleting +
    "/" +
    jobs
      .map((entry) => [entry.id, entry.status, entry.canDelete].join(":"))
      .join(",");
  if (historyKey !== historyRevision) {
    historyRevision = historyKey;
    history.replaceChildren(...jobs.map(historyItem));
    if (!jobs.length)
      history.append(
        node("li", { className: "hint" }, t("No videos yet.", "暂无任务。")),
      );
  }
  if (displayed !== (job?.id ?? null)) {
    stopSequence();
    player.pause();
    nativeFailed = false;
    presentedTime = undefined;
    displayed = job?.id ?? null;
    trajectory = null;
    worldData = null;
    pelvisData = null;
    worldCheck.update(null);
    coordinateSwitch.hidden = true;
    setPlaybackNotice("");
    worldUnavailable.hidden = true;
    showCoordinates(false);
    loaded = null;
    requestVersion += 1;
    sequencePreview.hidden = true;
    sequenceSeek.value = "0";
    previewIndex = -1;
    sequencePreview.removeAttribute("src");
    previewNotice.hidden = true;

    filename.textContent = job?.name ?? "";
    if (job && job.container !== "png") {
      player.src = "../api/jobs/" + job.id + "/video";
    } else if (player.hasAttribute("src")) {
      player.removeAttribute("src");
      player.load();
    }
  }
  const sequence =
    job?.container === "png" ||
    (nativeFailed && job?.videoUpload && job.frameCount > 0);
  player.hidden = !job || sequence || nativeFailed;
  sequencePreview.hidden = !sequence;
  sequenceControls.hidden = !job;
  playback.hidden = !job;
  caption.hidden = !job && !status.classList.contains("error");
  detailsPanel.hidden = !job?.summary;
  empty.hidden = !!job && (!nativeFailed || sequence);
  if (!empty.hidden)
    empty.textContent = t(
      "This video cannot be played in this browser.",
      "浏览器无法播放此视频。",
    );
  // Media events paint the source and trajectory together. A history poll only updates the controls.
  syncTransport();
  if (sequence && job.frameCount && !sequencePreview.hasAttribute("src"))
    requestSequenceFrame();
  {
    const notice = job?.error ?? job?.blendError;
    message(
      notice || phases[job?.status],
      !!notice,
      job?.failure ?? job?.exportFailure,
    );
  }
  const metricsKey = [
    job?.id,
    job?.status,
    JSON.stringify(job?.blends),
    job?.subjectExport,
    job?.canDelete,
    runtime?.ready.blend,
  ].join("/");
  if (metricsRevision !== metricsKey) {
    metricsRevision = metricsKey;
    displayMetrics(job);
  }
  renderProgress(job);
  if (!job) curvePanel.hidden = true;
  status.dataset.ready = String(
    job?.status === "completed" && !status.classList.contains("error"),
  );
  const fixed =
    job?.variant === "fixed_ground" ||
    job?.summary?.primary_output === "fixed_ground";
  if (fixed && job.subjectExport !== "available") {
    if (job.status === "completed" && job.subjectExport !== "queued") {
      setPlaybackNotice(
        job.subjectExport === "failed"
          ? t(
              "Pelvis tracking failed. Retry from the task header.",
              "骨盆轨迹未生成，可在文件名旁重试。",
            )
          : t(
              "Add the pelvis trajectory from the task header to play this saved job.",
              "在文件名旁补算骨盆轨迹后即可回放。",
            ),
      );
    } else if (job.status === "failed" || job.status === "cancelled") {
      setPlaybackNotice(
        t(
          "This job has no pelvis trajectory to play.",
          "该任务暂无可回放的骨盆轨迹。",
        ),
      );
    } else {
      setPlaybackNotice(
        t(
          "Playback will open when the pelvis trajectory is ready.",
          "骨盆轨迹生成后会自动显示。",
        ),
      );
    }
    return;
  }
  if (job?.summary && loaded !== job.id) {
    loaded = job.id;
    const version = requestVersion;
    if (fixed)
      setPlaybackNotice(t("Loading pelvis trajectory…", "正在载入骨盆轨迹…"));
    api("jobs/" + job.id + (fixed ? "/subject" : "/trajectory"))
      .then((result) => {
        if (version !== requestVersion) return;
        trajectory = result;
        pelvisData = {
          frames: result.frames,
          jumps: result.world?.diagnostics?.root_jumps ?? [],
        };
        worldData = fixed ? null : worldPreview(result);
        const legacyWorld = Boolean(worldData && !worldData.standingGround);
        coordinateSwitch.hidden = !legacyWorld;
        worldCheck.update(fixed || worldData?.standingGround ? null : result);
        worldUnavailable.hidden =
          fixed || job.variant === "subject_relative" || Boolean(worldData);
        worldUnavailable.textContent = worldUnavailable.hidden
          ? ""
          : unavailableWorld(result);
        setPlaybackNotice("");
        showCoordinates(
          legacyWorld && result.primary_output !== "subject_relative",
        );
        displayMetrics(jobs.find((entry) => entry.id === job.id) ?? job);
      })
      .catch(() => {
        if (version !== requestVersion) return;
        loaded = null;
        if (fixed)
          setPlaybackNotice(
            t(
              "Could not load the pelvis trajectory. Retrying…",
              "骨盆轨迹载入失败，正在重试…",
            ),
          );
      });
  }
}

let refreshing = false;
let listVersion = 0;
let firstList = true;
async function refresh(force = false) {
  if (refreshing && !force) return;
  const version = ++listVersion;
  refreshing = true;
  try {
    const response = await api("jobs");
    if (version !== listVersion) return;
    const becameEmpty = jobs.length > 0 && response.jobs.length === 0;
    jobs = response.jobs;
    if ((firstList && !jobs.length) || becameEmpty) setFormOpen(true);
    firstList = false;
    if (!jobs.some((job) => job.id === selected))
      selected = jobs[0]?.id ?? null;
    render();
  } catch {
    if (version === listVersion) message("network", true);
  } finally {
    if (version === listVersion) refreshing = false;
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
  coordinates.forEach((point, i) => {
    if (!point) return;
    const [x, y] = point;
    if (!i || !coordinates[i - 1] || breaks?.[i]) ctx.moveTo(x, y);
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

function drawPlan(
  ctx,
  w,
  h,
  { frames, isWorld, hasSubject, lengthUnit = "m" },
) {
  const span = Math.max(
    1,
    ...frames
      .filter((f) => f.position)
      .flatMap(({ position, subjectPosition }) =>
        (subjectPosition ? [position, subjectPosition] : [position]).map(
          ([x, y]) => Math.hypot(x, y),
        ),
      ),
  );
  const factor = (0.44 * Math.min(w, h)) / span;
  const project = ([x, y]) => [w * 0.5 + factor * x, h * 0.52 - factor * y];
  const points = frames.map((f) => (f.position ? project(f.position) : null));
  const people = hasSubject
    ? frames.map((f) => (f.subjectPosition ? project(f.subjectPosition) : null))
    : null;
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
  ctx.fillText(span.toFixed(1) + " " + lengthUnit, 10, h - 11);
  return { points, people };
}

function drawCurves(ctx, w, h, { frames, isWorld, jumps }) {
  const origin = isWorld ? frames.find((f) => f.position).position : [0, 0, 0];
  const positions = frames.map(({ position }) =>
    position?.map((value, i) => value - origin[i]),
  );
  const elevations = positions.map((p) =>
    p ? (Math.atan2(p[2], Math.hypot(p[0], p[1])) * 180) / Math.PI : null,
  );
  const distances = positions.map((position) =>
    position ? Math.hypot(...position) : null,
  );
  const gaps = frames.map((f, i) => i > 0 && f.shot !== frames[i - 1].shot);
  for (const [data, color, dash] of [
    [elevations, "#87e7d9", []],
    [distances, "#ffd3a0", [5, 4]],
  ]) {
    const known = data.filter((value) => value != null);
    const min = Math.min(...known);
    const max = Math.max(...known);
    ctx.setLineDash(dash);
    line(
      ctx,
      data.map((d, i) =>
        d == null
          ? null
          : [
              8 + ((w - 16) * i) / (data.length - 1),
              8 + (h - 22) * (max === min ? 0.5 : (max - d) / (max - min)),
            ],
      ),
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

function requestSequenceFrame() {
  if (!displayed || sequencePreview.hidden) return;
  const url = "../api/jobs/" + displayed + "/frame?index=" + sequenceSeek.value;
  if (
    sequencePreview.getAttribute("src") !== url ||
    (sequencePreview.complete && !sequencePreview.naturalWidth)
  )
    sequencePreview.src = url;
}

function displayPlaybackState(playing) {
  if (sequenceToggle.dataset.playing === String(playing)) return;
  sequenceToggle.textContent = playing ? t("Pause", "暂停") : t("Play", "播放");
  sequenceToggle.dataset.playing = String(playing);
}

function stopSequence() {
  clearInterval(sequencePlayback);
  sequencePlayback = undefined;
  displayPlaybackState(false);
}

function togglePlayback() {
  if (sequenceToggle.disabled) return;
  if (!sequencePreview.hidden) return toggleSequence();
  if (!player.paused) return player.pause();
  if (player.ended) player.currentTime = 0;
  void player.play().catch((error) => {
    if (error.name === "AbortError") return;
    previewNotice.textContent = t(
      "Playback could not start.",
      "未能开始播放。",
    );
    previewNotice.hidden = false;
  });
}

function stepFrame(delta) {
  player.pause();
  stopSequence();
  seekFrame(Number(sequenceSeek.value) + delta);
}

function toggleSequence() {
  if (sequencePlayback !== undefined) return stopSequence();
  if (sequencePreview.hidden || sequenceToggle.disabled) return;
  const last = Number(sequenceSeek.max);
  if (Number(sequenceSeek.value) === last) sequenceSeek.value = "0";
  requestSequenceFrame();
  displayPlaybackState(true);
  const fps =
    trajectory?.fps ??
    jobs.find((job) => job.id === displayed)?.summary?.fps ??
    25;
  sequencePlayback = setInterval(() => {
    // Do not replace an image request before the current frame has decoded.
    if (previewIndex !== Number(sequenceSeek.value)) return;
    if (previewIndex >= last) return stopSequence();
    sequenceSeek.value = String(previewIndex + 1);
    requestSequenceFrame();
  }, 1000 / fps);
}

function playbackInfo() {
  const job = jobs.find((entry) => entry.id === displayed);
  const fps = trajectory?.fps ?? job?.summary?.fps ?? 25;
  const nativeDuration = player.hidden ? NaN : player.duration;
  const count =
    trajectory?.frames.length ||
    job?.frameCount ||
    job?.summary?.frames ||
    (Number.isFinite(nativeDuration) ? Math.ceil(nativeDuration * fps) : 0);
  return {
    fps,
    count,
    duration: Number.isFinite(nativeDuration) ? nativeDuration : count / fps,
  };
}

function seekFrame(index) {
  const { fps, count } = playbackInfo();
  if (!count) return;
  presentedTime = undefined;
  const i = Math.max(0, Math.min(count - 1, Math.round(index)));
  sequenceSeek.value = String(i);
  if (!sequencePreview.hidden) requestSequenceFrame();
  else if (!player.hidden && player.readyState)
    player.currentTime = trajectory?.frames[i]?.t ?? i / fps;
}

function syncTransport() {
  if (!displayed) {
    clipMeta.textContent = "";
    return 0;
  }
  const { fps, count, duration } = playbackInfo();
  const png = !sequencePreview.hidden;
  const time = png
    ? Math.max(0, previewIndex) / fps
    : !player.paused && !player.seeking && presentedTime != null
      ? presentedTime
      : player.currentTime;
  const index = Math.max(0, Math.min(count - 1, Math.round(time * fps)));
  sequenceSeek.max = String(Math.max(0, count - 1));
  if (!png && !player.seeking) sequenceSeek.value = String(index);
  const requested = Number(sequenceSeek.value);
  const ready = count > 0 && (png || (!player.hidden && player.readyState > 0));
  sequenceToggle.disabled = sequenceSeek.disabled = !ready || count < 2;
  previousFrame.disabled = !ready || requested === 0;
  nextFrame.disabled = !ready || requested >= count - 1;
  const playing = png
    ? sequencePlayback !== undefined
    : !player.paused && !player.ended;
  displayPlaybackState(playing);
  timecode.textContent = count
    ? time.toFixed(2) + " / " + duration.toFixed(2) + " s"
    : "—";
  const sample = (worldMode ? worldData : pelvisData)?.frames[index];
  const state =
    sample && !sample.position
      ? t("Pose gap", "位姿缺测")
      : !worldMode && sample?.occlusion_recovery === "out_of_view"
        ? t("Subject out of view · estimated", "人物出画 · 位姿为估计")
        : !worldMode && sample?.occlusion_bridged
          ? t("Estimated pose", "位姿为估计")
          : "";
  frameCounter.textContent = count
    ? [
        t(`Frame ${index + 1} / ${count}`, `第 ${index + 1} / ${count} 帧`),
        state,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  frameCounter.dataset.frame = count ? String(index) : "";
  clipMeta.textContent = count
    ? [
        duration.toFixed(2) + " s",
        t(`${count} frames`, `${count} 帧`),
        fps + " fps",
      ].join(" · ")
    : "";
  return index;
}

function draw() {
  const view = worldMode ? worldData : pelvisData;
  const top = plan.hidden ? null : plot(plan, view, drawPlan);
  const side =
    curvePanel.open && !curvePanel.hidden
      ? plot(curves, view, drawCurves)
      : null;
  const fs = trajectory?.frames ?? [];
  const index = syncTransport();
  perspective.setFrame(view, index);
  if (top?.geometry?.points[index]) {
    const ctx = top.context;
    const { points, people } = top.geometry;
    const [cx, cy] = points[index];
    if (people?.[index]) dot(ctx, ...people[index], "#ffd09f", 4.5);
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
      distances[index] == null
        ? t("No supported pose", "本帧位姿缺测")
        : elevations[index].toFixed(1) +
            "°  ·  " +
            distances[index].toFixed(2) +
            " " +
            (view.lengthUnit ?? "m"),
      9,
      h - 4,
    );
  }
}

for (const event of [
  "timeupdate",
  "seeked",
  "loadedmetadata",
  "play",
  "pause",
  "ended",
])
  player.addEventListener(event, draw);
if (typeof player.requestVideoFrameCallback === "function") {
  let videoFrame = 0;
  function onVideoFrame(_, { mediaTime }) {
    presentedTime = mediaTime;
    draw();
    videoFrame = player.paused
      ? 0
      : player.requestVideoFrameCallback(onVideoFrame);
  }
  player.addEventListener("play", () => {
    presentedTime = undefined;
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
showCoordinates(false);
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
curvePanel.addEventListener("toggle", () => {
  if (curvePanel.open) draw();
});
document.addEventListener("keydown", (event) => {
  if (
    !displayed ||
    drawer.open ||
    exportMenu.open ||
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.target.closest?.(
      "input,select,textarea,button,a,video,summary,[contenteditable]",
    )
  )
    return;
  if (event.code === "Space") {
    if (event.repeat) return;
    togglePlayback();
  } else if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
    stepFrame(event.key === "ArrowLeft" ? -1 : 1);
  } else if (event.key.toLowerCase() === "r") perspective.reset();
  else return;
  event.preventDefault();
});
void refreshEnvironment();
await refresh();
setInterval(() => {
  if (!document.hidden) void refresh();
}, 600);
