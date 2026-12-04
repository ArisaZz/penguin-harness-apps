import { node, t } from "./desk-kit.js";

const beforeAfter = [t("Before", "修改前"), t("After", "修改后")];
const truthEstimate = [t("Ground truth", "真值"), t("Estimate", "估计值")];

// Entries follow the project changes in chronological order. Each pair comes
// from a single review window or evaluation set and shares its own unit.
const stages = [
  {
    id: "baseline",
    short: t("Start", "基线"),
    title: t("Initial pelvis-relative solver", "初始骨盆系求解"),
    footage: t("Before the crossing and parkour fixes", "横穿与跑酷片修复之前"),
    problem: t(
      "Could the early solver follow a person across the frame?",
      "最初的求解器能否跟上横穿画面的人？",
    ),
    change: t(
      "Run the archived pelvis solver on the four reference clips to establish the comparison point.",
      "取当时的骨盆求解器，用四段带真值的合成片测出比较起点。",
    ),
    measures: [],
  },
  // camera-test-large-motion/修复验证-0.7.5 and 修复验证-0.7.6, paired clip plots.
  {
    id: "crossing",
    short: t("Cross", "横穿"),
    title: t("Track the hips across the image", "横穿时跟住髋部"),
    footage: "01-skate-crossing.mp4 · 04-street-parkour.mp4",
    problem: t(
      "The skater crossed from right to left while the projected pelvis stayed near the middle. In the parkour shot, the trajectory turned sharply around one second.",
      "滑手从右向左经过，估计的骨盆却留在画面中间。跑酷片里，轨迹又在第 1 秒附近突然转向。",
    ),
    change: t(
      "Locate both hips in the full image. Check the same person in the original and mirrored views before accepting a heading change.",
      "先在原图定位双髋，再用镜像画面核对同一人的朝向。连续观测支持转向时才修正轨迹。",
    ),
    measures: [
      [
        t(
          "Skate crossing · estimated rotation from 1.92 to 2.36 s",
          "滑板 1.92–2.36 秒的估计转角",
        ),
        "91.7",
        "7.5",
        "°",
      ],
      [
        t(
          "Parkour · estimated rotation from 1.04 to 1.44 s",
          "跑酷 1.04–1.44 秒的估计转角",
        ),
        "116.0",
        "6.3",
        "°",
      ],
    ],
  },
  // camera-test-large-motion/修复验证-0.7.7/05-ice-turn_修复前后.png.
  {
    id: "ice",
    short: t("Turn", "转身"),
    title: t("Remove the jump during the ice turn", "校正滑冰转身时的瞬间跳转"),
    footage: "05-ice-turn.mp4",
    problem: t(
      "The estimate jumped between two adjacent frames as the skater turned. Over the whole shot the camera also appeared to make a full turn relative to the pelvis.",
      "滑冰者转身时，轨迹在相邻两帧间突然一跳。整段回放里，机位相对骨盆还绕了一圈。",
    ),
    change: t(
      "Use consistent hip and shoulder observations to constrain pelvis tilt. This reduced the local jump. The full-shot pelvis-relative azimuth still covered about one turn, which prompted us to test a fixed scene reference.",
      "用连续一致的肩髋观测约束骨盆倾斜，压低了局部跳转。整段的骨盆相对方位仍变化约一圈，这也促使我们后来用固定地面单独核对镜头运动。",
    ),
    measures: [
      [
        t(
          "Estimated rotation over the frame ending at 0.52 s",
          "0.52 秒处的相邻帧估计转角",
        ),
        "27.2",
        "2.0",
        "°",
      ],
    ],
  },
  // camera-test-occlusion/修复验证-0.7.8 and 修复验证-0.7.9, paired clip plots.
  {
    id: "occlusion",
    short: t("Hide", "遮挡"),
    title: t(
      "Reconnect the track through occlusion and re-entry",
      "遮挡和出画后接回人物",
    ),
    footage: "02-pillar-crossing.mp4 · 01-stair-railing.mp4",
    problem: t(
      "The pelvis projection stuck to the pillar after the person passed it. On the stairs it jumped to the railing when the person left the frame.",
      "人物经过立柱后，骨盆投影还停在柱子上。楼梯片里，人物从画面右侧离开再折返，投影一度跳到了栏杆上。",
    ),
    change: t(
      "Bridge missing observations using the visible poses on either side. Mark the hidden interval as predicted, then reacquire the person on re-entry.",
      "把完全遮挡和出画的帧标记为预测，用消失前和重现后的可见姿态连接轨迹。楼梯片里，人物从右侧折返后，腰部投影重新跟上了人。",
    ),
    measures: [
      [
        t(
          "Pillar · cumulative estimated rotation from full occlusion to reappearance",
          "立柱片从完全遮挡到首次重现的累计估计转角",
        ),
        "30.0",
        "7.7",
        "°",
      ],
    ],
  },
  // camera-runs/码头转头修复-0.7.10/04_lalaland_pier_修复前后.png.
  {
    id: "head",
    short: t("Head", "转头"),
    title: t("Separate a head turn from a pelvis turn", "区分转头与骨盆转动"),
    footage: "04_lalaland_pier.mp4",
    problem: t(
      "At the start of the pier shot the subject turned his head while his torso stayed nearly still. The estimated camera traced a wide arc.",
      "码头片开头，人物只是转头，躯干基本不动，估计的相机却画出了一段大弧线。",
    ),
    change: t(
      "Check the shoulders and hips from the first frame before using the head direction to change the pelvis heading.",
      "从首帧起就用肩髋复核身体朝向，减少单独一次头部转动对骨盆方位的影响。",
    ),
    measures: [
      [
        t(
          "Estimated rotation at 0.56 s relative to frame one",
          "0.56 秒相对首帧的估计转角",
        ),
        "113.8",
        "4.7",
        "°",
      ],
      [
        t(
          "Estimated displacement over the same interval",
          "同一时段的估计位移",
        ),
        "5.32",
        "0.30",
        " m",
      ],
    ],
  },
  // camera-runs/heading-model-20261202/验证报告.md, final independent confirmation.
  {
    id: "heading",
    short: t("Facing", "方位"),
    title: t("Retrain the pelvis heading model", "重训骨盆方位模型"),
    footage: t(
      "14 independent Blender clips · 2,050 frames",
      "14 段独立 Blender 合成片 · 2,050 帧",
    ),
    problem: t(
      "Head direction alone was unreliable when the head turned independently. Hips and feet alone could also give the wrong facing when the legs left the frame.",
      "头可以独立转动，而只看髋和脚，在下半身出画时又容易认反正面和背面。",
    ),
    change: t(
      "Add independently animated heads to the training data. On the selection set the lower-body-only readout had 38.32° error, versus 11.03° using head, hips and feet. Adopt the combined readout and keep the earlier recovery method during prolonged occlusion. Freeze the candidate before checking the final 14 clips.",
      "训练时增加头部独立转动的场景。选型集上，只看下半身的方位误差为 38.32°，同时看头、髋和脚为 11.03°，因此采用三者融合，持续遮挡时沿用原有恢复方法。定下模型后，再用 14 段独立片与真值逐片对照。",
    ),
    measures: [
      [
        t("Mean rotation error across clips", "按片平均的旋转误差"),
        "10.21",
        "5.22",
        "°",
      ],
      [
        t(
          "Pelvis-frame position RMSE across clips",
          "按片平均的骨盆系位置 RMSE",
        ),
        "69.02",
        "32.17",
        " cm",
      ],
    ],
  },
  // The remaining measurements come from docs/standing-ground.zh.md, in experiment order.
  {
    id: "fusion",
    short: t("Fuse", "辅助"),
    title: t("Use the floor to help locate the pelvis", "用地面辅助骨盆定位"),
    footage: t(
      "Calibrated synthetic dolly · 125 frames",
      "已标定的合成推轨片 · 125 帧",
    ),
    problem: t(
      "When both the subject and the camera moved, body observations alone gave an unstable estimate of camera-to-person distance.",
      "人和镜头同时运动时，只靠人体观测很难稳定估计两者之间的距离。",
    ),
    change: t(
      "Use background motion to align observations. Where the floor has metric scale, use foot contact to locate the body and recheck the torso. A candidate that only corrected observed frames caused jumps at predicted frames and was discarded.",
      "先用背景转动对齐各帧。地面具备米制尺度时，再用脚底落点定位人体并复核躯干。试过只修正直接观测帧，结果在预测帧交界处跳动，因此淘汰了这条分支。",
    ),
    measures: [
      [
        t(
          "Aligned trajectory error · pelvis baseline vs. full floor assistance",
          "骨盆基线与完整地面辅助的对齐位置误差（ATE）",
        ),
        "160.53",
        "40.77",
        " cm",
      ],
    ],
  },
  {
    id: "distant",
    short: t("Far", "远景"),
    title: t(
      "Stabilize heading when the subject is distant",
      "远景中分别判断位置和朝向",
    ),
    footage: "03-forest-crossing.mp4",
    problem: t(
      "The pelvis projection missed the distant walker. Correcting its position still left a large turn in the final second.",
      "森林横穿片里，远处行人的腰部先是没跟准。校正位置后，最后一秒又出现了大幅转向。",
    ),
    change: t(
      "Find the torso after aligning the background, then check heading independently across frames. When heading evidence runs out, carry the supported estimate forward with the measured camera rotation. Over that final second the background also turned 0.76°.",
      "先对齐背景、找回躯干，再独立检查多帧肩髋朝向。片尾看得见位置但看不清朝向时，用最近可靠朝向和背景转动推算。同期背景转角也是 0.76°。",
    ),
    measures: [
      [
        t(
          "Net pelvis-relative rotation from 4.56 to 5.56 s",
          "4.56–5.56 秒相对骨盆的净转角",
        ),
        "91.87",
        "0.76",
        "°",
      ],
    ],
  },
  {
    id: "follow",
    short: t("Follow", "跟拍"),
    title: t(
      "Correct the pelvis projection in a side-follow shot",
      "校正侧向跟拍的片尾漂移",
    ),
    footage: "03-plaza-side-follow.mp4",
    problem: t(
      "Near the end of the plaza shot, the estimated pelvis followed a foot and the trajectory swung outward.",
      "广场片尾，骨盆投影落到了脚部，抬脚时轨迹跟着大幅摆动。",
    ),
    change: t(
      "Project the estimated pelvis back into the frame and check it against both hips in the original and mirrored image. Correct a sustained offset. The median pixel discrepancy over 24 sampled frames fell from 84.4 to 3.2 px.",
      "把估计的骨盆投回原片，与原图和镜像中的双髋比较，持续偏离时才修正。24 帧抽查中，投影偏差中位数从 84.4 像素降到 3.2 像素。",
    ),
    measures: [
      [
        t(
          "Peak estimated rotation relative to 5.92 s, through 6.96 s",
          "5.92–6.96 秒相对该时段首帧的峰值转角",
        ),
        "50.1",
        "6.8",
        "°",
      ],
    ],
  },
  {
    id: "floor",
    short: t("Floor", "地面"),
    title: t(
      "Solve in the fixed scene and review relative to the pelvis",
      "固定地面求解，按骨盆回放",
    ),
    footage: t(
      "Static crossing and moving dolly · 125 frames each",
      "定机位横穿与移动推轨 · 各 125 帧合成片",
    ),
    problem: t(
      "A stationary camera can change position relative to a moving or turning person. We needed an independent check of how the camera moved across the scene.",
      "人在走动或转身时，机位相对骨盆也会变化。要判断摄影机本身有没有移动，需要一个固定在场地里的参照。",
    ),
    change: t(
      "Solve the camera in a fixed ground frame. With metric floor support, convert both poses into the pelvis frame for playback. Otherwise use the body observations for the relative pose. On the static crossing the true and estimated end-to-end displacements were both 0 m.",
      "先在固定地面中求相机位姿。有米制地面时换算出相机相对骨盆的位姿，地面证据不足时用人体观测完成相对回放。定机位横穿片的首尾位移真值和估计均为 0 m。",
    ),
    labels: truthEstimate,
    measures: [
      [
        t(
          "Dolly · end-to-end ground-frame displacement",
          "推轨片的地面系首尾位移",
        ),
        "1.10",
        "1.12",
        " m",
      ],
    ],
  },
];

const metrics = {
  latency: [t("CPU time per frame", "CPU 单帧耗时"), " ms"],
  ate_cm: [t("Position error (ATE)", "位置误差（ATE）"), " cm"],
  rotation_deg: [t("Rotation error", "旋转误差"), "°"],
  rpe_translation_cm: [
    t("Frame-to-frame translation error", "相邻帧位移误差"),
    " cm",
  ],
  rpe_rotation_deg: [t("Frame-to-frame rotation error", "相邻帧旋转误差"), "°"],
};
const scoreTitle = t("Overall score", "综合得分");
const replayURL = new URL("./evolution-replay.json", import.meta.url);

function stageScores(report) {
  const cases = Object.keys(report.clips);
  const frames = cases.reduce(
    (total, key) => total + report.clips[key].frames,
    0,
  );
  return stages.map(({ id }) => {
    const clips = cases.map((key) => report.stages[id].clips[key]);
    const mean = (fn) =>
      clips.reduce((sum, clip) => sum + fn(clip), 0) / clips.length;
    const values = {};
    for (const key of Object.keys(metrics)) {
      if (key !== "latency") values[key] = mean((clip) => clip[key]);
    }
    values.latency =
      clips.reduce((sum, clip) => sum + clip.elapsed_ms, 0) / frames;
    const rpe = mean((clip) =>
      Math.hypot(clip.rpe_translation_cm, clip.rpe_rotation_deg),
    );
    values.score =
      100 / (values.ate_cm + 0.001) +
      10 / (values.rotation_deg + 0.001) +
      10 / (rpe + 0.001) -
      Math.log(values.latency);
    return values;
  });
}

function svg(tag, attrs, content) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  if (content !== undefined) el.textContent = content;
  return el;
}

// Geometry and stroke styles follow the archived five-round pelvis-convergence.svg.
function marker(x, y, series) {
  const attrs = { class: "evo-marker " + series };
  return series === "previous"
    ? svg("circle", { ...attrs, cx: x, cy: y, r: 3 })
    : svg("rect", { ...attrs, x: x - 3, y: y - 3, width: 6, height: 6 });
}

function lineChart(rows, key, onSelect) {
  const isScore = key === "score";
  const [label, unit] = isScore ? [scoreTitle, ""] : metrics[key];
  const chart = svg("g", {
    role: "group",
    "aria-label": label,
    class: "evo-axes",
  });
  const left = isScore ? 43 : 365,
    right = isScore ? 321 : 645;
  const top = 21,
    bottom = 214.4;
  const values = rows.map((row) => row[key]);
  const domain = key === "latency" ? [...values, 20] : values;
  const lo = Math.min(...domain),
    hi = Math.max(...domain);
  const span = hi - lo || Math.max(1, Math.abs(hi) * 0.1);
  const min = lo - span * 0.05;
  // Leave space for the two legend entries inside the left plot.
  const max = hi + span * (isScore ? 0.25 : 0.05);
  const rawStep = (max - min) / 8;
  const power = 10 ** Math.floor(Math.log10(rawStep));
  const step = [1, 2, 2.5, 5, 10].find((n) => n * power >= rawStep) * power;
  const x = (i) =>
    left + ((i / (rows.length - 1) + 0.05) / 1.1) * (right - left);
  const y = (n) => bottom - ((n - min) / (max - min)) * (bottom - top);
  for (let i = Math.ceil(min / step); i <= Math.floor(max / step); i++) {
    const value = i * step;
    const cy = y(value);
    chart.append(
      svg("line", { x1: left, x2: right, y1: cy, y2: cy, class: "evo-grid" }),
      svg("line", {
        x1: left - 3.5,
        x2: left,
        y1: cy,
        y2: cy,
        class: "evo-tick",
      }),
      svg(
        "text",
        { x: left - 7, y: cy + 3.5, "text-anchor": "end" },
        String(Number(value.toFixed(3))).replace("-", "−"),
      ),
    );
  }
  chart.append(
    svg("rect", {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
      class: "evo-frame",
    }),
  );
  const axisX = isScore ? 9 : 335,
    midY = (top + bottom) / 2;
  chart.append(
    svg(
      "text",
      {
        transform: "translate(" + axisX + " " + midY + ") rotate(-90)",
        "text-anchor": "middle",
      },
      unit ? label + " (" + unit.trim() + ")" : label,
    ),
    svg(
      "text",
      { x: (left + right) / 2, y: 244, "text-anchor": "middle" },
      t("Stage", "阶段"),
    ),
  );
  if (key === "latency")
    chart.append(
      svg("line", {
        x1: left,
        x2: right,
        y1: y(20),
        y2: y(20),
        class: "evo-limit",
      }),
    );

  for (const series of ["previous", "current"]) {
    const offset = series === "previous" ? 1 : 0;
    const points = values
      .slice(0, values.length - offset)
      .map((v, i) => [x(i + offset), y(v)]);
    chart.append(
      svg("polyline", {
        points: points.map((p) => p.join(",")).join(" "),
        class: "evo-series " + series,
      }),
      ...points.map(([cx, cy]) => marker(cx, cy, series)),
    );
  }
  stages.forEach((stage, i) => {
    const cx = x(i);
    chart.append(
      svg("line", {
        x1: cx,
        x2: cx,
        y1: bottom,
        y2: bottom + 3.5,
        class: "evo-tick",
      }),
      svg(
        "text",
        { x: cx, y: bottom + 14.6, "text-anchor": "middle" },
        String(i),
      ),
    );
    const name = stage.title + " · " + values[i].toFixed(2) + unit;
    const target = svg("g", {
      tabindex: 0,
      role: "button",
      "aria-label": name,
      "data-stage": stage.id,
      class: "evo-point",
    });
    const hitWidth = x(1) - x(0);
    target.append(
      svg("title", {}, name),
      svg("rect", {
        x: cx - hitWidth / 2,
        y: top,
        width: hitWidth,
        height: bottom - top + 16,
        class: "evo-hit",
      }),
      svg("circle", { cx, cy: y(values[i]), r: 6, class: "evo-focus" }),
    );
    target.addEventListener("click", () => onSelect(i));
    target.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onSelect(i);
      }
    });
    chart.append(target);
  });
  if (isScore) {
    const legend = svg("g", { class: "evo-legend" });
    const names = [
      t("Previous stage", "上一阶段"),
      t("Current stage", "本阶段"),
    ];
    ["previous", "current"].forEach((series, i) => {
      const cy = 34.1 + 15 * i;
      legend.append(
        svg("line", {
          x1: right - 107,
          x2: right - 87,
          y1: cy,
          y2: cy,
          class: "evo-series " + series,
        }),
        marker(right - 97, cy, series),
        svg("text", { x: right - 79, y: cy + 3.5 }, names[i]),
      );
    });
    chart.append(legend);
  }
  return chart;
}

function evidence(stage, rows, index) {
  const reading = (key) => {
    const previous = index ? rows[index - 1][key].toFixed(2) + " → " : "";
    return previous + rows[index][key].toFixed(2) + metrics[key][1];
  };
  const labels = stage.labels || beforeAfter;
  return node(
    "div",
    { className: "evo-detail" },
    node(
      "h4",
      {},
      index
        ? t("Stage " + index, "第 " + index + " 阶段") + " · " + stage.title
        : stage.title,
    ),
    node(
      "p",
      { className: "evo-summary" },
      t("Four-clip replay", "四片统一回测") +
        " · ATE " +
        reading("ate_cm") +
        " · " +
        t("Rotation error ", "旋转误差 ") +
        reading("rotation_deg"),
    ),
    node(
      "small",
      {},
      index
        ? (stage.footage.endsWith(".mp4")
            ? t("Real footage · estimated motion", "实拍复核 · 轨迹估计值")
            : t("Blender ground-truth check", "Blender 真值复核")) + " · "
        : "",
      node("span", {}, stage.footage),
    ),
    node("p", {}, stage.problem),
    node("p", {}, stage.change),
    stage.measures.length
      ? node(
          "ul",
          {},
          stage.measures.map(([label, a, b, unit]) =>
            node(
              "li",
              {},
              label,
              " · ",
              labels[0] + " ",
              node("strong", {}, a + unit),
              " → ",
              labels[1] + " ",
              node("strong", {}, b + unit),
            ),
          ),
        )
      : null,
  );
}

function charts(report) {
  const rows = stageScores(report);
  let current = stages.length - 1;
  const selector = node(
    "select",
    { ariaLabel: t("Comparison metric", "对照指标") },
    Object.entries(metrics).map(([key, [label]]) =>
      node("option", { value: key }, label),
    ),
  );
  selector.value = "rotation_deg";
  const title = t(
    "Camera tracking on four fixed clips",
    "相机轨迹反求在四段固定测试片上的表现",
  );
  const figure = svg("svg", {
    viewBox: "0 15 648 233.4",
    class: "evo-figure",
    role: "group",
    "aria-label": title,
  });
  const right = svg("g", {});
  figure.append(lineChart(rows, "score", selectStage), right);
  const paper = node(
    "figure",
    { className: "evo-paper" },
    node("figcaption", {}, title),
    node("div", { className: "evo-figure-scroll" }, figure),
    node(
      "small",
      { className: "evo-swipe" },
      t("Scroll sideways to see both plots", "左右滑动查看两幅图"),
    ),
  );
  const stageLabel = node("span"),
    scoreValue = node("strong"),
    metricValue = node("strong"),
    delta = node("span");
  const metricLabel = node("span");
  const reference = node(
    "span",
    {},
    t("Target < 20 ms/frame", "目标 < 20 ms/帧"),
  );
  const controls = node(
    "div",
    { className: "evo-controls" },
    node("label", {}, t("Right plot", "右图指标"), selector),
    reference,
  );
  const detail = node("div", { ariaLive: "polite" });
  const readout = node(
    "div",
    { className: "evo-readout" },
    stageLabel,
    node("span", {}, scoreTitle + " ", scoreValue, delta),
    node("span", {}, metricLabel, metricValue),
  );
  function selectStage(index) {
    current = index;
    const stage = stages[index],
      values = rows[index];
    for (const point of figure.querySelectorAll(".evo-point"))
      point.setAttribute(
        "aria-pressed",
        String(point.dataset.stage === stage.id),
      );
    stageLabel.textContent = index + " · " + stage.short;
    scoreValue.textContent = values.score.toFixed(2);
    const change = index ? values.score - rows[index - 1].score : 0;
    delta.textContent = index
      ? " (" + (change > 0 ? "+" : "") + change.toFixed(2) + ")"
      : "";
    metricValue.textContent =
      values[selector.value].toFixed(2) + metrics[selector.value][1];
    metricLabel.textContent = metrics[selector.value][0] + " ";
    detail.replaceChildren(evidence(stage, rows, index));
  }
  function setMetric() {
    right.replaceChildren(lineChart(rows, selector.value, selectStage));
    reference.hidden = selector.value !== "latency";
    selectStage(current);
  }
  selector.onchange = setMetric;
  setMetric();
  controls.append(readout);
  return [paper, controls, detail];
}

export function evolutionPanel() {
  const content = node("div");
  const method = node(
    "details",
    { className: "evo-method" },
    node("summary", {}, t("How these scores were measured", "回测与评分口径")),
    node(
      "p",
      {},
      t(
        "Every snapshot received the same PNGs and intrinsics for a static crossing, dolly, occlusion and turn. All four were scored against the Blender camera-in-pelvis poses. The official acceptance set contains 20 private clips.",
        "横穿、推轨、遮挡、转身四段合成片各长 5–6 秒，均为 25 fps，共 550 帧。各阶段使用相同的 PNG 序列和内参，按相机相对骨盆的 Blender 真值评分。需求文档的正式验收使用另外 20 段隐藏片。",
      ),
    ),
    node(
      "p",
      {},
      t(
        "ATE uses SE(3) alignment. Each clip contributes equally to ATE, rotation error and RPE. The local RPE index combines translation in units of 1 cm and rotation in units of 1° by the Euclidean norm per clip. Time is the total for all four sequences divided by their frame count, on one offline CPU core, including solver startup and JSON output. Each clip was timed once per stage, so small score changes can reflect timing noise.",
        "ATE 按 SE(3) 刚体对齐。位置误差、旋转误差和 RPE 均按片等权平均。本地 RPE 指数以 1 cm 和 1° 为单位，将每片的相邻帧位移和旋转误差分别平方，相加后开方。耗时按四片总用时除以总帧数，使用单核离线 CPU，计入求解器启动和写出 JSON。每个阶段每片计时一次，微小分差会受耗时波动影响。",
      ),
    ),
    node(
      "p",
      {},
      t(
        "Local scoring weights follow the project. Scores can be negative when the time penalty exceeds the accuracy terms. The dashed line marks the document’s target of under 20 ms per frame.",
        "按项目既有权重计算本地综合分，耗时扣分大于精度项之和时，综合分为负。耗时图的虚线标出文档要求的每帧 20 ms 界限，目标是低于这条线。",
      ),
    ),
    node(
      "code",
      {},
      "100/(ATE + ε) + 10/(RotErr + ε) + 10/(RPE + ε) − ln(ms/frame), ε = 0.001",
    ),
    node(
      "a",
      { href: replayURL.href, download: "evolution-replay.json" },
      t("Download per-clip measurements", "下载逐片回测数据"),
    ),
  );
  async function load() {
    content.replaceChildren(
      node("p", {}, t("Loading measurements…", "正在读取回测数据…")),
    );
    try {
      const response = await fetch(replayURL);
      if (!response.ok) throw new Error("Replay unavailable");
      content.replaceChildren(...charts(await response.json()), method);
    } catch {
      content.replaceChildren(
        node(
          "p",
          {},
          t("Could not load the experiment data.", "未能读取实验数据。"),
        ),
        node("button", { type: "button", onclick: load }, t("Retry", "重试")),
      );
    }
  }
  load();
  return node(
    "section",
    { className: "camera-evolution" },
    node("h3", {}, t("Camera tracking evolution", "轨迹反求优化历程")),
    node(
      "p",
      { className: "evolution-intro" },
      t(
        "Stage 0 is the baseline. Select a point in stages 1–9 to inspect the change and its clip review.",
        "第 0 阶段是基线。点选第 1–9 阶段的节点，可查看当时发现的问题、改法和专项验证结果。",
      ),
    ),
    content,
  );
}
