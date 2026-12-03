import { node, t } from "./desk-kit.js";

const fixed = (value, digits = 2) => value.toFixed(digits);
const methods = {
  地面单应: "Floor homography",
  轮廓尺度: "Silhouette scale",
  时序平滑: "Temporal fit",
  消失方向: "Vanishing axes",
  稀疏姿态: "Sparse pose",
  骨盆航向: "Pelvis heading",
  航向投票: "Heading voting",
  随机视角: "Randomized views",
  足部接触: "Foot contact",
  背景残差: "Background residual",
  独立平移: "Independent translation",
  多帧遮挡确认: "Occlusion confirmation",
  五帧航向: "Five-frame heading",
  重拟合平移头: "Translation refit",
  遮挡双端桥接: "Occlusion bridge",
  消失点初版: "Vanishing-line probe",
  跨段尺度: "Scale fit",
  首帧朝向: "Initial facing",
  焦距门控: "Lens consensus",
  建筑线与身高: "Structure and height",
  早期正式入口: "Early calibrated",
  "v4 正式入口": "v4 calibrated",
  "v4 视频入口": "v4 video",
  "v5 正式入口": "v5 calibrated",
  "v5 视频入口": "v5 video",
};
const method = (row) => t(methods[row.method] ?? row.method, row.method);
const svg = (tag, props, ...children) => {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(props)) el.setAttribute(key, value);
  el.append(...children);
  return el;
};
const statusOf = (row) =>
  row.phase === "frozen"
    ? "holdout"
    : row.decision === "淘汰"
      ? "rejected"
      : "kept";

const symbols = ["A", "W", "R", "E"];

function describe(row) {
  const detail = [
    row.method ? method(row) : row.label,
    t("Capability score ", "综合能力分 ") + fixed(row.total) + "/100",
    symbols.map((key) => key + " " + fixed(row.capability[key], 3)).join(" · "),
    row.retreat_reason &&
      t("Trial finding · ", "退步／淘汰原因 · ") + row.retreat_reason,
  ];
  if (row.kind === "round")
    detail.push(
      row.hypothesis,
      row.change,
      "ATE " +
        fixed(row.ATE) +
        " cm · RotErr " +
        fixed(row.RotErr) +
        "° · RPE " +
        fixed(row.RPE),
      fixed(row.latency) + " ms · Score " + fixed(row.candidate_score, 3),
      row.split + " · " + row.commit,
    );
  if (row.kind === "world")
    detail.push(
      "W 0 → " +
        fixed(row.measured.W, 1) +
        " · +" +
        fixed(row.improvement_total, 1),
      t(
        "Synthetic verification, confidence grading and film comparison",
        "合成验证、可信度分级与真片对照",
      ),
      row.commit,
    );
  if (row.kind === "robustness")
    detail.push(
      t("Gray subject recall", "灰白检出") +
        " " +
        (row.gray.total - row.gray.missed) +
        "/" +
        row.gray.total,
      t("False positives under full occlusion", "完全遮挡误报") +
        " " +
        row.occlusion.false_visible +
        "/" +
        row.occlusion.total,
      t("Low-texture passes", "低纹理可解") +
        " " +
        row.low_texture_passed +
        "/" +
        row.low_texture.clips.length,
    );
  return detail.filter(Boolean).join("\n");
}

function gainLabel(row) {
  const gains = row.improvement;
  if (gains.W)
    return (
      "W 0→" +
      fixed(row.capability.W, 1) +
      " · +" +
      fixed(row.improvement_total, 0)
    );
  if (gains.R) return "R +" + fixed(gains.R, 3);
  if (gains.A) return "A +" + fixed(gains.A, 2) + (gains.E ? " · E +1" : "");
  return Object.hasOwn(gains, "E") ? "E +" + fixed(gains.E, 2) : "";
}

function scoreChart(timeline, detail) {
  const width = Math.max(990, timeline.length * 32 + 82);
  const height = 341;
  const left = 43,
    right = width - 42,
    top = 56,
    bottom = 234;
  const x = (i) => left + ((right - left) * (i + 0.5)) / timeline.length;
  const y = (score) => bottom - (score / 100) * (bottom - top);
  const chart = svg("svg", {
    viewBox: [0, 0, width, height].join(" "),
    width,
    height,
    class: "evolution-chart",
    role: "group",
    "aria-label": t("Cumulative capability score by round", "各轮综合能力分"),
  });
  chart.append(
    svg(
      "text",
      { x: left, y: 20, class: "evolution-chart-title" },
      t(
        "Capability · 45A + 20W + 20R + 15E",
        "综合能力分 · 45A + 20W + 20R + 15E",
      ),
    ),
  );
  for (let mark = 0; mark <= 100; mark += 20) {
    chart.append(
      svg("line", {
        x1: left,
        x2: right,
        y1: y(mark),
        y2: y(mark),
        class: "evolution-grid",
      }),
      svg(
        "text",
        { x: left - 7, y: y(mark) + 4, "text-anchor": "end" },
        String(mark),
      ),
    );
  }
  const points = timeline.flatMap((row, i) =>
    row.kind === "product" ? [] : [{ row, i }],
  );
  for (const [i, item] of timeline.entries()) {
    if (item.kind !== "product") continue;
    const cx = x(i);
    const label = t("Product milestone", "产品里程碑") + " · " + item.label;
    chart.append(
      svg(
        "g",
        { class: "evolution-milestone" },
        svg("title", {}, label + " · " + item.commit),
        svg("line", { x1: cx, x2: cx, y1: 39, y2: bottom + 8 }),
        svg(
          "text",
          {
            x: cx + (cx > width - 155 ? -4 : 4),
            y: 47,
            "text-anchor": cx > width - 155 ? "end" : "start",
          },
          item.label,
        ),
      ),
    );
  }
  chart.append(
    svg("polyline", {
      points: points
        .map(({ row, i }) => [x(i), y(row.total)].join(","))
        .join(" "),
      class: "evolution-curve",
    }),
  );
  const labels = [];
  for (const [round, { row, i }] of points.entries()) {
    const cx = x(i),
      cy = y(row.total);
    const status = row.retreat_reason ? "rejected" : statusOf(row);
    const parts = describe(row);
    const label = gainLabel(row);
    const group = svg(
      "g",
      {
        class: "evolution-point " + status,
        tabindex: 0,
        role: "img",
        "aria-label": parts,
        "data-score": row.total,
      },
      svg("title", {}, parts),
      svg("circle", { cx, cy, r: 13, class: "evolution-hit" }),
      svg("circle", { cx, cy, r: label ? 5.5 : 4, class: "evolution-marker" }),
    );
    if (label) {
      const caption = (row.method ? method(row) : row.label) + " · " + label;
      const length = Array.from(caption).reduce(
        (sum, ch) => sum + (ch.codePointAt(0) > 255 ? 12 : 7),
        0,
      );
      const tx = Math.min(cx + 8, width - length - 10);
      const overlap = (lineY) =>
        labels.some(
          (box) =>
            Math.abs(box.y - lineY) < 16 &&
            tx < box.x + box.length + 4 &&
            tx + length + 4 > box.x,
        );
      let labelY = Math.max(72, cy - 18);
      while (overlap(labelY)) {
        labelY = labelY - 17 < 72 ? cy + 22 : labelY - 17;
        if (labelY > cy) {
          while (overlap(labelY)) labelY += 17;
          break;
        }
      }
      labels.push({ x: tx, y: labelY, length });
      group.append(
        svg("line", {
          x1: cx,
          x2: Math.max(tx, Math.min(cx, tx + length)),
          y1: cy,
          y2: labelY - 4,
          class: "evolution-divider",
        }),
        svg("text", { x: tx, y: labelY, class: "evolution-gain" }, caption),
      );
    }
    if (row.retreat_reason)
      group.append(
        svg(
          "text",
          {
            x: cx,
            y: cy + 18,
            "text-anchor": "middle",
            class: "evolution-retreat",
          },
          t("▼", "▼"),
        ),
      );
    if (round % 4 === 0 || round === points.length - 1)
      chart.append(
        svg(
          "text",
          { x: cx, y: bottom + 21, "text-anchor": "middle" },
          String(round + 1),
        ),
      );
    if (row.split && points[round - 1]?.row.split !== row.split)
      chart.append(
        svg(
          "text",
          {
            x: cx - 6,
            y: bottom + 38,
            class: "evolution-split",
            transform: `rotate(30 ${cx - 6} ${bottom + 38})`,
          },
          row.split,
        ),
      );
    for (const event of ["pointerenter", "focus", "click"])
      group.addEventListener(event, () => {
        detail.textContent = parts;
      });
    chart.append(group);
  }
  return node("div", { className: "evolution-scroll" }, chart);
}

function roundTable(rows) {
  const headings = [
    t("Method", "方法"),
    "ATE (cm)",
    "RotErr (°)",
    "RPE",
    "ms",
    t("Raw Score", "原始 Score"),
    t("Capability", "综合分"),
    t("Decision", "取舍"),
  ].map((label) => node("th", { scope: "col" }, label));
  return node(
    "div",
    { className: "evolution-table" },
    node(
      "table",
      {},
      node("thead", {}, node("tr", {}, headings)),
      node(
        "tbody",
        {},
        rows.map((row) =>
          node(
            "tr",
            { className: "evolution-" + statusOf(row) },
            node("th", { scope: "row", title: describe(row) }, method(row)),
            ...[row.ATE, row.RotErr, row.RPE, row.latency].map((n) =>
              node("td", {}, fixed(n)),
            ),
            node(
              "td",
              {},
              (row.parent_score == null
                ? ""
                : fixed(row.parent_score, 3) + " → ") +
                fixed(row.candidate_score, 3),
            ),
            node("td", {}, fixed(row.total)),
            node(
              "td",
              {},
              row.decision + (row.reason ? " · " + row.reason : ""),
            ),
          ),
        ),
      ),
    ),
  );
}

function pelvisTrials() {
  const table = node("table", {});
  const details = node(
    "details",
    {},
    node("summary", {}, t("0.3.0 · five CPU trials", "0.3.0 · 五轮 CPU 实验")),
    node("div", { className: "evolution-table" }, table),
  );
  void fetch("./pelvis-trials.json")
    .then(async (response) => {
      if (!response.ok) throw new Error("missing_results");
      const data = await response.json();
      const labels = [
        t("Round", "轮次"),
        t("Candidate", "候选"),
        t("Selected", "保留"),
        "ATE (cm)",
        "RotErr (°)",
        t("Adjacent RPE (cm)", "相邻帧 RPE (cm)"),
        "ms",
      ];
      table.append(
        node(
          "thead",
          {},
          node(
            "tr",
            {},
            labels.map((label) => node("th", { scope: "col" }, label)),
          ),
        ),
      );
      const body = node("tbody", {});
      for (const r of data.rounds) {
        const m = r.fixed_core[r.candidate];
        body.append(
          node(
            "tr",
            {},
            node("th", { scope: "row" }, String(r.round)),
            node("td", {}, r.candidate),
            node("td", {}, r.selected),
            ...[
              m.ate_cm,
              m.rotation_deg,
              m.rpe_translation_cm,
              m.input_to_output_ms,
            ].map((n) => node("td", {}, fixed(n))),
          ),
        );
      }
      table.append(body);
      details.append(
        hintText(
          t(
            "Candidate metrics use the same four clips in every round. Selection uses each round’s expanded development set.",
            "表中候选指标始终来自同样四段。每轮的取舍依据该轮扩充后的整个开发集。",
          ),
        ),
      );
    })
    .catch(() =>
      details.append(
        hintText(
          t("Could not load pelvis trials.", "无法读取骨盆系实验记录。"),
        ),
      ),
    );
  return details;
}

function poseComparison(version, file, elevation) {
  const table = node("table", {});
  const note = hintText("");
  const panel = node(
    "details",
    {},
    node(
      "summary",
      {},
      t(version + " · held-out comparison", version + " · 留出集对比"),
    ),
    node("div", { className: "evolution-table" }, table),
    note,
  );
  void fetch(file)
    .then(async (response) => {
      if (!response.ok) throw new Error("missing_results");
      const { holdout } = await response.json();
      const labels = [
        t("Solver", "求解器"),
        t("Pelvis RMSE (cm)", "原坐标 RMSE (cm)"),
        "RotErr (°)",
        elevation
          ? t("Elevation error (°)", "仰角误差 (°)")
          : t("Azimuth error > 90°", "方位偏差 > 90°"),
        t("Docker ms/frame", "含容器启动 ms/帧"),
      ];
      const body = node("tbody", {});
      for (const [name, row] of Object.entries(holdout.clip_means)) {
        body.append(
          node(
            "tr",
            {},
            node("th", { scope: "row" }, name),
            ...[
              fixed(row.raw_rmse_cm),
              fixed(row.rotation_deg),
              elevation
                ? fixed(row.elevation_mae_deg)
                : fixed(row.azimuth_gt90_pct) + "%",
              fixed(row.wall_ms_per_frame),
            ].map((value) => node("td", {}, value)),
          ),
        );
      }
      table.append(
        node(
          "thead",
          {},
          node(
            "tr",
            {},
            labels.map((label) => node("th", { scope: "col" }, label)),
          ),
        ),
        body,
      );
      note.textContent = t(
        `${holdout.clips} new synthetic clips, ${holdout.frames} frames, one offline CPU core.`,
        `${holdout.clips} 段新合成片，共 ${holdout.frames} 帧，单核断网运行。`,
      );
    })
    .catch(() => {
      note.textContent = t(
        "Could not load the comparison.",
        "无法读取留出集对比。",
      );
    });
  return panel;
}

export function evolutionPanel() {
  const body = node(
    "div",
    { className: "evolution-content" },
    hintText(t("Loading optimization history…", "正在读取优化记录…")),
  );
  const panel = node(
    "section",
    { className: "camera-card camera-evolution" },
    node("h2", {}, t("Optimization history", "优化记录")),
    poseComparison("0.6.0", "./pelvis-reacquire.json", false),
    poseComparison("0.5.1", "./pelvis-recovery.json", true),
    poseComparison("0.5.0", "./pelvis-inclination.json", true),
    poseComparison("0.4.0", "./pelvis-heading.json", false),
    pelvisTrials(),
    body,
  );
  void fetch("./evolution.json")
    .then(async (response) => {
      if (!response.ok) throw new Error("evolution_missing");
      const { timeline, weights } = await response.json();
      const rows = timeline.filter((row) => row.kind === "round");
      const detail = node(
        "p",
        { className: "evolution-detail", role: "status" },
        t(
          "Focus or hover for the evidence for each round.",
          "悬停或聚焦查看各项能力、原始跑分和退步原因。",
        ),
      );
      const labels = [
        t("Accuracy", "精度"),
        t("World", "世界系"),
        t("Robustness", "鲁棒性"),
        t("Efficiency", "效率"),
      ];
      body.replaceChildren(
        node(
          "p",
          { className: "evolution-key" },
          ...symbols.map((key, i) =>
            node("span", {}, key + " " + labels[i] + " " + weights[key] + "%"),
          ),
          node("span", {}, t("▼ Rejected or regression", "▼ 淘汰／退步")),
          node(
            "span",
            {},
            t("┊ Product milestone (unscored)", "┊ 产品里程碑（不计分）"),
          ),
        ),
        scoreChart(timeline, detail),
        hintText(
          t(
            "Retained, evidenced gains form the curve. Accuracy is normalized within its fold. Rejected results remain in the details. Cross-fold raw scores are not compared.",
            "主线累计保留且有实测证据的能力。精度在折内归一化，跨折原始分数不可直接比较。淘汰轮保留实测值与原因。",
          ),
        ),
        detail,
        node(
          "details",
          {},
          node("summary", {}, t("Round measurements", "逐轮指标")),
          roundTable(rows),
        ),
      );
    })
    .catch(() => {
      body.textContent = t(
        "Could not load optimization history.",
        "无法读取优化记录。",
      );
    });
  return panel;
}

function hintText(text) {
  return node("p", { className: "hint" }, text);
}
