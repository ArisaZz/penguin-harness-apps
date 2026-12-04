import { node, t } from "./desk-kit.js";

const notes = {
  baseline: {
    label: t("Pelvis baseline", "骨盆基线"),
    change: t(
      "Estimate the camera pose relative to the pelvis from body observations. This snapshot sets the baseline for all four replay clips.",
      "从人体观测估计相机相对骨盆的位置和朝向，以这一阶段在四段片上的结果作为基线。",
    ),
  },
  crossing: {
    label: t("Crossing", "横穿定位"),
    change: t(
      "Track both hips in the full image and verify heading against the mirrored image.",
      "在原图中跟住双髋，再用镜像画面复核朝向，减少人物横穿时的轨迹跳转。",
    ),
    evidence: t(
      "01-skate-crossing.mp4 · Estimated rotation over 1.92–2.36 s fell from 91.7° to 7.5°. In 04-street-parkour.mp4 it fell from 116.0° to 6.3° over 1.04–1.44 s.",
      "滑板片 01-skate-crossing.mp4 在 1.92–2.36 秒的估计转角从 91.7° 降到 7.5°。跑酷片 04-street-parkour.mp4 在 1.04–1.44 秒从 116.0° 降到 6.3°。",
    ),
  },
  ice: {
    label: t("Turn stability", "转身防跳"),
    change: t(
      "Use consistent shoulder and hip observations to constrain pelvis tilt during a turn.",
      "用连续的肩髋观测约束骨盆倾斜，减少转身时相邻帧的突然跳转。",
    ),
    evidence: t(
      "05-ice-turn.mp4 · At 0.52 s the estimated frame-to-frame turn fell from 27.2° to 2.0°. Across the full shot the pelvis-relative azimuth still covered about one turn.",
      "滑冰片 05-ice-turn.mp4 在 0.52 秒处的相邻帧估计转角从 27.2° 降到 2.0°。整段机位相对骨盆的方位仍变化约一圈。",
    ),
  },
  occlusion: {
    label: t("Reacquisition", "遮挡重连"),
    change: t(
      "Bridge a missing interval using the visible poses on both sides. Reacquire the subject after occlusion or re-entry.",
      "用遮挡前和重现后的可见姿态连接轨迹，将缺测帧标记为预测，人物重新入画后再锁定双髋。",
    ),
    evidence: t(
      "02-pillar-crossing.mp4 · Estimated cumulative rotation from full occlusion to reappearance fell from 30.0° to 7.7°. Re-entry was also checked on 01-stair-railing.mp4.",
      "立柱片 02-pillar-crossing.mp4 从完全遮挡到重现的累计估计转角从 30.0° 降到 7.7°，并在楼梯片 01-stair-railing.mp4 上复核了出画再入画。",
    ),
  },
  head: {
    label: t("Head turns", "转头解耦"),
    change: t(
      "Check the torso from the first frame so that an isolated head turn has less influence on the pelvis heading.",
      "从首帧起复核肩部和髋部，减少单独转头对骨盆朝向估计的影响。",
    ),
    evidence: t(
      "04_lalaland_pier.mp4 · At 0.56 s the estimated rotation from frame one fell from 113.8° to 4.7°, and displacement from 5.32 m to 0.30 m.",
      "码头片 04_lalaland_pier.mp4 在前 0.56 秒的估计转角从 113.8° 降到 4.7°，估计位移从 5.32 米降到 0.30 米。",
    ),
  },
  heading: {
    label: t("Heading model", "方位模型重训"),
    change: t(
      "Retrain the heading model with independent head motion and combine head, hip and foot observations. Keep the earlier recovery method during sustained occlusion.",
      "加入头部独立转动的训练场景，融合头、髋和脚来判断身体朝向。持续遮挡时沿用原有的恢复方法。",
    ),
    evidence: t(
      "On 14 independent Blender clips (2,050 frames), mean rotation error fell from 10.21° to 5.22° and pelvis-frame position RMSE from 69.02 to 32.17 cm.",
      "在另行验证的 14 段 Blender 真值片、2,050 帧上，平均旋转误差从 10.21° 降到 5.22°，骨盆系位置 RMSE 从 69.02 cm 降到 32.17 cm。",
    ),
  },
  fusion: {
    label: t("Floor assistance", "引入地面辅助"),
    change: t(
      "Align observations using the background. When ground scale is known, use foot contact to locate the body and recheck the torso. The output stays relative to the pelvis.",
      "用背景转动对齐各帧。有米制地面时，再用脚底落点定位人体、复核躯干，最终输出相机相对骨盆的位姿。",
    ),
    evidence: t(
      "On the 125-frame calibrated dolly clip, aligned position error was 160.53 cm for the pelvis baseline, 158.62 cm with background assistance and 40.77 cm with full ground assistance.",
      "在另行标定的 125 帧推轨片上，骨盆基线、仅用背景辅助、完整地面辅助的位置误差（ATE）依次为 160.53、158.62、40.77 cm。",
    ),
  },
  distant: {
    label: t("Distant heading", "远景朝向"),
    change: t(
      "After aligning the background, evaluate torso position and heading independently. Propagate the last supported heading with the observed background rotation.",
      "背景对齐后分别判断躯干位置和朝向。远处的人仍可定位、朝向已看不清时，用最近可信朝向和背景转动推算。",
    ),
    evidence: t(
      "03-forest-crossing.mp4 · The net pelvis-relative turn over 4.56–5.56 s fell from 91.87° to 0.76°. The measured background turn was also 0.76°.",
      "森林片 03-forest-crossing.mp4 在 4.56–5.56 秒的骨盆相对净转角从 91.87° 降到 0.76°，同期测得的背景转角也是 0.76°。",
    ),
  },
  follow: {
    label: t("Side-follow drift", "跟拍纠偏"),
    change: t(
      "Project the pelvis back into the frame and check it against both hips to correct sustained drift toward the feet.",
      "把骨盆投回原片，用原图和镜像中的双髋复核，修正侧向跟拍时估计位置持续偏向脚部的问题。",
    ),
    evidence: t(
      "03-plaza-side-follow.mp4 · Peak estimated rotation over 5.92–6.96 s fell from 50.1° to 6.8°. Median projection discrepancy over 24 sampled frames fell from 84.4 to 3.2 px.",
      "广场片 03-plaza-side-follow.mp4 在 5.92–6.96 秒的峰值估计转角从 50.1° 降到 6.8°。抽查 24 帧，投影偏差中位数从 84.4 像素降到 3.2 像素。",
    ),
  },
};

const signed = (value) => (value > 0 ? "+" : "") + value.toFixed(2);
const svg = (tag, props, ...children) => {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(props)) el.setAttribute(key, value);
  el.append(...children);
  return el;
};

function measurements(report) {
  const clipIds = Object.keys(report.clips);
  const frames = clipIds.reduce((sum, id) => sum + report.clips[id].frames, 0);
  return Object.entries(notes).map(([id, note]) => {
    const clips = clipIds.map((key) => report.stages[id].clips[key]);
    const mean = (fn) =>
      clips.reduce((sum, clip) => sum + fn(clip), 0) / clips.length;
    const ate = mean((c) => c.ate_cm);
    const rotation = mean((c) => c.rotation_deg);
    const rpe = mean((c) =>
      Math.hypot(c.rpe_translation_cm, c.rpe_rotation_deg),
    );
    const latency = clips.reduce((sum, c) => sum + c.elapsed_ms, 0) / frames;
    const score =
      100 / (ate + 0.001) +
      10 / (rotation + 0.001) +
      10 / (rpe + 0.001) -
      Math.log(latency);
    return { id, ...note, ate, rotation, rpe, latency, score };
  });
}

function scoreChart(rows, detail) {
  const width = 990,
    height = 268;
  const left = 57,
    right = width - 66,
    top = 60,
    bottom = height - 47;
  const deltas = rows.map((row) => row.score - rows[0].score);
  const lowest = Math.min(...deltas),
    highest = Math.max(...deltas);
  const rough = (highest - lowest || 1) / 6;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].find((n) => n * power >= rough) * power;
  const low = Math.floor(lowest / step) * step;
  const high = Math.ceil(highest / step) * step;
  const x = (i) => left + (i / (rows.length - 1)) * (right - left);
  const y = (value) =>
    bottom - ((value - low) / (high - low || step)) * (bottom - top);
  const title = t(
    "Replay score change from the pelvis baseline",
    "综合回测得分变化（相对骨盆基线）",
  );
  const chart = svg("svg", {
    viewBox: `0 0 ${width} ${height}`,
    class: "evolution-chart",
    role: "group",
    "aria-label": title,
  });
  chart.append(
    svg("text", { x: left, y: 19, class: "evolution-chart-title" }, title),
  );
  for (let i = 0; i <= Math.round((high - low) / step); i++) {
    const value = low + i * step,
      cy = y(value);
    chart.append(
      svg("line", {
        x1: left,
        x2: right,
        y1: cy,
        y2: cy,
        class: "evolution-grid",
      }),
      svg(
        "text",
        { x: left - 9, y: cy + 4, "text-anchor": "end" },
        signed(value),
      ),
    );
  }
  const fusion = rows.findIndex((row) => row.id === "fusion");
  const boundary = (x(fusion - 1) + x(fusion)) / 2;
  chart.append(
    svg(
      "g",
      { class: "evolution-milestone" },
      svg("line", { x1: boundary, x2: boundary, y1: 33, y2: bottom + 8 }),
      svg("text", { x: left, y: 42 }, t("Pelvis frame", "骨盆参考系")),
      svg(
        "text",
        { x: boundary + 8, y: 42 },
        t("Pelvis with ground assistance", "骨盆＋地面辅助"),
      ),
    ),
  );
  chart.append(
    svg("polyline", {
      points: deltas.map((v, i) => x(i) + "," + y(v)).join(" "),
      class: "evolution-curve",
    }),
  );

  function select(index) {
    const row = rows[index];
    for (const point of chart.querySelectorAll(".evolution-point"))
      point.setAttribute(
        "aria-pressed",
        String(point.dataset.stage === row.id),
      );
    detail.replaceChildren(
      node("strong", {}, row.label + " · " + signed(deltas[index])),
      node("p", {}, row.change),
      ...(row.evidence ? [node("p", {}, row.evidence)] : []),
      node(
        "small",
        {},
        t("Four-clip replay", "四片统一回测") +
          " · ATE " +
          row.ate.toFixed(2) +
          " cm · " +
          t("Rotation error ", "旋转误差 ") +
          row.rotation.toFixed(2) +
          "° · RPE " +
          row.rpe.toFixed(2) +
          " · CPU " +
          row.latency.toFixed(2) +
          t(" ms/frame", " ms/帧") +
          " · " +
          t("Score ", "综合得分 ") +
          row.score.toFixed(2),
      ),
    );
  }
  rows.forEach((row, i) => {
    const cx = x(i),
      cy = y(deltas[i]);
    const label = row.label + " · " + signed(deltas[i]);
    const scoreX =
      i + 1 < rows.length && y(deltas[i + 1]) < cy - 42 ? cx - 12 : cx;
    const point = svg(
      "g",
      {
        class: "evolution-point",
        tabindex: 0,
        role: "button",
        "aria-label": label,
        "data-stage": row.id,
        "data-score": deltas[i],
      },
      svg("title", {}, label),
      svg("rect", {
        x: cx - 44,
        y: top - 12,
        width: 88,
        height: bottom - top + 48,
        class: "evolution-hit",
      }),
      svg("circle", { cx, cy, r: 5, class: "evolution-marker" }),
      svg(
        "text",
        {
          x: scoreX,
          y: cy - 13,
          "text-anchor": "middle",
          class: "evolution-gain",
        },
        signed(deltas[i]),
      ),
      svg(
        "text",
        { x: cx, y: bottom + 25, "text-anchor": "middle" },
        row.label,
      ),
    );
    for (const event of ["pointerenter", "focus", "click"])
      point.addEventListener(event, () => select(i));
    point.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        select(i);
      }
    });
    chart.append(point);
  });
  select(rows.length - 1);
  return node("div", { className: "evolution-scroll" }, chart);
}

export function evolutionPanel() {
  const panel = node("section", { className: "camera-evolution" });
  const detail = node("div", { className: "evolution-detail", role: "status" });
  async function load() {
    panel.replaceChildren(
      node(
        "p",
        { className: "hint" },
        t("Loading replay data…", "正在读取回测数据…"),
      ),
    );
    try {
      const response = await fetch("./pelvis-history.json");
      if (!response.ok) throw new Error("missing_replay");
      const report = await response.json();
      panel.replaceChildren(
        scoreChart(measurements(report), detail),
        node(
          "p",
          { className: "hint" },
          t(
            "Four Blender clips, 550 frames, one CPU core. Zero is the pelvis baseline. Higher scores mean better combined accuracy and runtime. Each clip was timed once per stage. Select a point for its clip review.",
            "同一组 4 段 Blender 真值片，共 550 帧，单核 CPU 回测。基线为 0，得分越高，综合精度和耗时表现越好。每片每阶段计时一次，小分差会受耗时波动影响。点选节点可查看专项验证。",
          ),
        ),
        detail,
      );
    } catch {
      panel.replaceChildren(
        node(
          "p",
          { className: "hint" },
          t("Could not load replay data.", "未能读取回测数据。"),
        ),
        node("button", { type: "button", onclick: load }, t("Retry", "重试")),
      );
    }
  }
  load();
  return panel;
}
