import { button, field, hint, node, t } from "./desk-kit.js";

export function groundCalibration(sourceFile) {
  const mode = node(
    "select",
    {},
    node("option", { value: "auto" }, t("Automatic", "自动识别")),
    node(
      "option",
      { value: "tile" },
      t("Measured square tiles", "已知方砖边长"),
    ),
    node(
      "option",
      { value: "rect" },
      t("Mark a measured rectangle", "标定地面矩形"),
    ),
  );
  const width = node("input", { type: "number", min: "0.001", step: "any" });
  const depth = node("input", { type: "number", min: "0.001", step: "any" });
  const first = field(t("First edge (m)", "第一条边长（米）"), width);
  const next = field(t("Second edge (m)", "第二条边长（米）"), depth);
  const preview = node("canvas", {
    className: "camera-calibration-preview",
    width: 480,
    height: 270,
  });
  const message = hint("");
  let media,
    fileUrl,
    corners = [];
  function draw() {
    const ctx = preview.getContext("2d");
    ctx.clearRect(0, 0, preview.width, preview.height);
    if (!media || !(media.naturalWidth || media.readyState >= 2)) return;
    ctx.drawImage(media, 0, 0, preview.width, preview.height);
    ctx.strokeStyle = ctx.fillStyle = "#21e2bd";
    ctx.lineWidth = 2;
    ctx.font = "bold 16px sans-serif";
    ctx.beginPath();
    corners.forEach(([x, y], i) => {
      const px = x * preview.width,
        py = y * preview.height;
      if (i) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
      ctx.fillRect(px - 2, py - 2, 5, 5);
      ctx.fillText(String(i + 1), px + 5, py - 5);
    });
    if (corners.length === 4) ctx.closePath();
    ctx.stroke();
  }
  const reset = button(t("Clear corners", "重选角点"), () => {
    corners = [];
    draw();
  });
  preview.addEventListener("click", (event) => {
    if (
      corners.length >= 4 ||
      !media ||
      !(media.naturalWidth || media.readyState >= 2)
    )
      return;
    const rect = preview.getBoundingClientRect();
    corners.push([
      (event.clientX - rect.left) / rect.width,
      (event.clientY - rect.top) / rect.height,
    ]);
    draw();
  });
  const marking = node("div", {}, message, preview, reset);
  function reload() {
    corners = [];
    if (fileUrl) URL.revokeObjectURL(fileUrl);
    media = fileUrl = null;
    first.hidden = mode.value === "auto";
    marking.hidden = next.hidden = mode.value !== "rect";
    draw();
    if (marking.hidden) return;
    const [file, video] = sourceFile();
    message.textContent = file
      ? t(
          "Click four corners in perimeter order. Enter the lengths 1–2 and 2–3.",
          "在首帧沿矩形边缘依次点选四角，输入 1–2 和 2–3 两条边的实际长度。",
        )
      : t("Select the source file first.", "请先选择视频或 PNG 序列。");
    if (!file) return;
    const source = video ? document.createElement("video") : new Image();
    media = source;
    if (video) {
      source.muted = true;
      source.preload = "auto";
      source.playsInline = true;
    }
    source.addEventListener(video ? "loadeddata" : "load", () => {
      if (source !== media) return;
      const w = source.videoWidth || source.naturalWidth,
        h = source.videoHeight || source.naturalHeight;
      preview.width = Math.min(640, w);
      preview.height = Math.round((preview.width * h) / w);
      draw();
    });
    source.addEventListener("error", () => {
      if (source === media)
        message.textContent = t(
          "Cannot display the first frame. Use a PNG sequence to mark it.",
          "浏览器无法显示首帧，可使用 PNG 序列标定。",
        );
    });
    fileUrl = URL.createObjectURL(file);
    source.src = fileUrl;
  }
  function value() {
    if (mode.value === "auto") return undefined;
    if (!(width.valueAsNumber > 0))
      throw new Error("invalid_ground_calibration");
    if (mode.value === "tile") return { tile_size_m: width.valueAsNumber };
    if (corners.length !== 4 || !(depth.valueAsNumber > 0))
      throw new Error("invalid_ground_calibration");
    return {
      corners,
      width_m: width.valueAsNumber,
      depth_m: depth.valueAsNumber,
    };
  }
  mode.addEventListener("change", reload);
  reload();
  return {
    element: node(
      "div",
      {},
      field(t("Ground calibration", "地面标定"), mode),
      first,
      next,
      marking,
    ),
    reload,
    value,
  };
}
