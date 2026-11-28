import { node, t } from "./desk-kit.js";

const fixed = (value, digits = 2) => value.toFixed(digits);
const phases = {
  m4: t("M4 · Synthetic", "M4 · 合成五轮"),
  precision: t("Precision", "精度攻坚"),
  generalization: t("Generalization", "泛化攻坚"),
  frozen: t("Frozen acceptance", "冻结验收"),
};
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

function describe(row) {
  return [
    method(row),
    row.hypothesis,
    row.reason,
    "ATE " +
      fixed(row.ATE) +
      " cm · RotErr " +
      fixed(row.RotErr) +
      "° · RPE " +
      fixed(row.RPE),
    fixed(row.latency) + " ms · Score " + fixed(row.candidate_score, 3),
    row.split + " · " + row.commit,
  ]
    .filter(Boolean)
    .join("\n");
}

function scoreChart(rows, detail) {
  const width = Math.max(910, rows.length * 56);
  const height = 313;
  const left = 53;
  const top = 38;
  const bottom = 208;
  const step = (width - left - 45) / rows.length;
  const x = (i) => left + (i + 0.5) * step;
  const values = rows.map((row) => row.candidate_score);
  const spread = Math.max(...values) - Math.min(...values);
  const tick = spread > 12 ? 5 : spread > 6 ? 2 : 1;
  const low = Math.floor(Math.min(0, ...values) / tick) * tick;
  const high = Math.ceil(Math.max(...values) / tick) * tick;
  const y = (value) =>
    bottom - ((value - low) / (high - low || 1)) * (bottom - top);
  const chart = svg("svg", {
    viewBox: [0, 0, width, height].join(" "),
    width,
    height,
    class: "evolution-chart",
    role: "group",
    "aria-label": t("Unified score by round", "各轮统一分数"),
  });
  chart.append(
    svg("text", { x: left, y: 17, class: "evolution-chart-title" }, "Score"),
  );
  for (let i = 0; i < rows.length;) {
    const first = i;
    const phase = rows[i].phase;
    while (i < rows.length && rows[i].phase === phase) i++;
    chart.append(
      svg("rect", {
        x: x(first) - step / 2,
        y: 25,
        width: step * (i - first),
        height: bottom - 25,
        class: "evolution-band",
      }),
    );
    chart.append(
      svg("line", {
        x1: x(first) - step / 2,
        x2: x(first) - step / 2,
        y1: 25,
        y2: bottom,
        class: "evolution-divider",
      }),
    );
    chart.append(
      svg(
        "text",
        { x: (x(first) + x(i - 1)) / 2, y: 34, "text-anchor": "middle" },
        phases[phase],
      ),
    );
  }
  for (let mark = low; mark <= high; mark += tick) {
    chart.append(
      svg("line", {
        x1: left,
        x2: width - 45,
        y1: y(mark),
        y2: y(mark),
        class: "evolution-grid",
      }),
    );
    chart.append(
      svg(
        "text",
        { x: left - 8, y: y(mark) + 4, "text-anchor": "end" },
        String(mark),
      ),
    );
  }
  const points = rows.map((row, i) => ({
    row,
    x: x(i),
    y: y(row.candidate_score),
  }));
  for (const status of ["kept", "holdout"]) {
    const selected = points.filter(({ row }) => statusOf(row) === status);
    chart.append(
      svg("polyline", {
        points: selected.map((p) => p.x + "," + p.y).join(" "),
        class: "evolution-curve " + status,
      }),
    );
  }
  for (const { row, x: cx, y: cy } of points) {
    const status = statusOf(row);
    const group = svg(
      "g",
      {
        class: "evolution-point " + status,
        tabindex: 0,
        role: "img",
        "aria-label": describe(row),
      },
      svg("title", {}, describe(row)),
      svg("circle", { cx, cy, r: 13, class: "evolution-hit" }),
      status === "holdout"
        ? svg("path", {
            d: "M " + cx + " " + (cy - 6) + " l 6 6 -6 6 -6 -6 Z",
            class: "evolution-marker",
          })
        : svg("circle", {
            cx,
            cy,
            r: status === "kept" ? 5 : 4,
            class: "evolution-marker",
          }),
      svg(
        "text",
        {
          x: cx,
          y: bottom + 16,
          transform: "rotate(52 " + cx + " " + (bottom + 16) + ")",
          class: "evolution-method",
        },
        method(row),
      ),
    );
    for (const event of ["pointerenter", "focus", "click"])
      group.addEventListener(event, () => {
        detail.textContent = describe(row);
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
    "Score",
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
    body,
  );
  void fetch("./evolution.json")
    .then(async (response) => {
      if (!response.ok) throw new Error("evolution_missing");
      const rows = await response.json();
      const detail = node(
        "p",
        { className: "evolution-detail", role: "status" },
        t(
          "Focus or hover on a point for its measurements and commit.",
          "悬停或聚焦圆点可查看指标、假设与提交。",
        ),
      );
      body.replaceChildren(
        node(
          "p",
          { className: "hint" },
          t(
            "Clips and folds can differ by phase. Scores from different splits are shown for context.",
            "各阶段的片段和评测折可能不同，跨折分数用于回顾过程。",
          ),
        ),
        node(
          "p",
          { className: "evolution-key" },
          node(
            "span",
            { className: "evolution-key-kept" },
            t("● Kept · train", "● 保留 · 训练"),
          ),
          node("span", {}, t("○ Discarded", "○ 淘汰")),
          node(
            "span",
            { className: "evolution-key-holdout" },
            t("◆ Frozen · holdout", "◆ 冻结 · 留出"),
          ),
        ),
        scoreChart(rows, detail),
        detail,
        node(
          "p",
          { className: "hint" },
          rows
            .filter((r) => r.decision === "淘汰")
            .map((r) => method(r) + " · " + r.reason)
            .join(" ／ "),
        ),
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
