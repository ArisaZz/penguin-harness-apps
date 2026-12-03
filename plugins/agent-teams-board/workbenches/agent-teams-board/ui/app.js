// Agent Teams Board — UI.
// Renders the stored review records served by the workbench handler:
// left column = review session activity feed + members, right column = task
// dependency DAG with upstream blocking highlight and a detail drawer.

const t = (en, zh) =>
  (document.documentElement.lang || "en").startsWith("zh") ? zh : en;

const node = (tag, attrs = {}, ...children) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function")
      el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  el.append(...children.filter((c) => c != null));
  return el;
};

const STATUS_LABELS = {
  pending: ["pending", "待领取"],
  claimed: ["claimed", "已领取"],
  in_progress: ["in progress", "进行中"],
  waiting_on_dependencies: ["waiting on dependencies", "等待前置依赖"],
  completed: ["completed", "已完成"],
  failed: ["failed", "失败"],
  cancelled: ["cancelled", "已取消"],
};

const badge = (status) => {
  const [en, zh] = STATUS_LABELS[status] ?? [status, status];
  return node("span", { class: "atb-badge s-" + status }, t(en, zh));
};

// Header + launch form are built ONCE and never redrawn: the 2s data poll
// must not replace the URL input (focus + IME state would be lost mid-typing
// on every refresh tick). Only the data zone below is redrawn.
const launchInput = node("input", {
  type: "url",
  name: "repoUrl",
  placeholder: t(
    "https://github.com/owner/repository",
    "https://github.com/owner/repository",
  ),
  "aria-label": t("Repository URL", "仓库地址"),
});
const reviewerInput = node("input", {
  type: "text",
  name: "reviewerAgentId",
  placeholder: t(
    "restricted reviewer agent id (required)",
    "受限评审 agent id（必填）",
  ),
  "aria-label": t("Reviewer agent id", "评审 agent id"),
});
const launchErrorEl = node("span", {
  class: "atb-empty",
  role: "alert",
  style: "display:none",
});
const launchButton = node(
  "button",
  {
    class: "wb-primary",
    onclick: async () => {
      launchErrorEl.style.display = "none";
      const repoUrl = launchInput.value.trim();
      const reviewerAgentId = reviewerInput.value.trim();
      if (!repoUrl || !reviewerAgentId) {
        launchErrorEl.textContent = !repoUrl
          ? t("A repository URL is required.", "请填写要评审的仓库地址。")
          : t(
              "A restricted reviewer agent id is required: reviewers must run read-only.",
              "请填写受限评审 agent id：评审必须以只读 agent 运行。",
            );
        launchErrorEl.style.display = "";
        return;
      }
      launchButton.disabled = true;
      try {
        const { teamId } = await api("/launch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ repoUrl, reviewerAgentId }),
        });
        launchInput.value = "";
        selectedTeamId = teamId;
        selectedTaskId = null;
        await refresh();
      } catch (err) {
        launchErrorEl.textContent = err.message || String(err);
        launchErrorEl.style.display = "";
      } finally {
        launchButton.disabled = false;
      }
    },
  },
  t("Start review run", "发起评审运行"),
);

const clock = (iso) => {
  try {
    return new Date(iso).toLocaleTimeString(document.documentElement.lang, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
};

// --- api ---------------------------------------------------------------------

async function api(path, opts) {
  const res = await fetch("../api" + path, {
    cache: "no-store",
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok)
    throw Object.assign(new Error(data.error || "request failed"), { data });
  return data;
}

// --- state -------------------------------------------------------------------

let teams = [];
let selectedTeamId = null;
let selectedTaskId = null;
let highlightedUpstream = null; // task id whose upstream chain is highlighted
let loadError = "";

const findTeam = () => teams.find((x) => x.id === selectedTeamId) ?? null;

const upstreamOf = (team, taskId) => {
  const task = team.tasks.find((x) => x.id === taskId);
  if (!task) return new Set();
  const seen = new Set();
  const walk = (id) => {
    for (const dep of team.tasks.find((x) => x.id === id)?.dependencies ?? []) {
      if (seen.has(dep)) continue;
      seen.add(dep);
      walk(dep);
    }
  };
  walk(taskId);
  return seen;
};

const memberName = (team, id) => {
  const m = team.members.find((x) => x.id === id);
  if (m) return m.role === "captain" ? t("captain", "队长") : m.role;
  if (id === "board") return t("board", "看板");
  return id === "captain" ? t("captain", "队长") : id;
};

// --- render: left column (feed + members) ---------------------------------------

function renderMembers(team) {
  return node(
    "ul",
    { class: "atb-members" },
    ...team.members.map((m) =>
      node(
        "li",
        {},
        node("span", {
          class:
            "dot " +
            (m.status === "working"
              ? "working"
              : m.status === "failed"
                ? "failed"
                : "idle"),
          title: m.status,
        }),
        node(
          "strong",
          {},
          m.role === "captain" ? t("captain", "队长") : m.role,
        ),
        node(
          "span",
          { class: "atb-meta" },
          m.status +
            (m.lastActiveAt
              ? " · " + t("active", "活跃") + " " + clock(m.lastActiveAt)
              : ""),
        ),
      ),
    ),
  );
}

function renderFeed(team) {
  if (!team.feed.length)
    return node(
      "p",
      { class: "atb-empty" },
      t(
        "Activity from the review sessions will appear here.",
        "评审会话的活动将显示在此处。",
      ),
    );
  return node(
    "ul",
    { class: "atb-feed" },
    ...team.feed
      .slice(0, 80)
      .map((item) =>
        node(
          "li",
          { class: item.member === "captain" ? "atb-captain" : undefined },
          node("span", { class: "who" }, memberName(team, item.member)),
          node("span", { class: "kind" }, item.kind),
          node("span", { class: "when" }, clock(item.at)),
          node("div", {}, item.summary || "…"),
        ),
      ),
  );
}

// --- render: right column (DAG) ---------------------------------------------------

const NODE_W = 168;
const NODE_H = 46;
const GAP_X = 64;
const GAP_Y = 26;
const LAYER = { t1: 0, t2: 0, t3: 0, t4: 0, t5: 1 };

function dagLayout(team) {
  const layers = new Map();
  for (const task of team.tasks) {
    const depth =
      LAYER[task.id] ??
      (task.dependencies.length
        ? 1 + Math.max(...task.dependencies.map((d) => layers.get(d) ?? 0))
        : 0);
    layers.set(task.id, depth);
  }
  const perLayer = new Map();
  for (const task of team.tasks) {
    const depth = layers.get(task.id) ?? 0;
    if (!perLayer.has(depth)) perLayer.set(depth, []);
    perLayer.get(depth).push(task);
  }
  const pos = new Map();
  let maxRows = 0;
  for (const [depth, list] of perLayer) {
    maxRows = Math.max(maxRows, list.length);
    list.forEach((task, i) =>
      pos.set(task.id, {
        x: 16 + depth * (NODE_W + GAP_X),
        y: 16 + i * (NODE_H + GAP_Y),
      }),
    );
  }
  const width =
    16 +
    (perLayer.size ? Math.max(...perLayer.keys()) + 1 : 0) * (NODE_W + GAP_X);
  const height = 16 + maxRows * (NODE_H + GAP_Y);
  return { pos, width, height };
}

function renderDag(team) {
  const { pos, width, height } = dagLayout(team);
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", width);
  svg.setAttribute("height", height);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", t("Task dependency DAG", "任务依赖 DAG"));

  const upstream = highlightedUpstream
    ? upstreamOf(team, highlightedUpstream)
    : new Set();

  // edges first (under nodes)
  for (const task of team.tasks) {
    for (const dep of task.dependencies) {
      const from = pos.get(dep);
      const to = pos.get(task.id);
      if (!from || !to) continue;
      const x1 = from.x + NODE_W;
      const y1 = from.y + NODE_H / 2;
      const x2 = to.x;
      const y2 = to.y + NODE_H / 2;
      const mid = (x1 + x2) / 2;
      const path = document.createElementNS(svgNS, "path");
      path.setAttribute(
        "d",
        `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`,
      );
      const hot =
        highlightedUpstream &&
        (dep === highlightedUpstream || upstream.has(dep));
      path.setAttribute("class", "edge" + (hot ? " hot" : ""));
      svg.append(path);
      const depTask = team.tasks.find((x) => x.id === dep);
      const unmet = depTask && depTask.status !== "completed";
      const label = document.createElementNS(svgNS, "text");
      label.setAttribute("x", mid);
      label.setAttribute("y", (y1 + y2) / 2 - 4);
      label.setAttribute("text-anchor", "middle");
      label.setAttribute("class", "edge-label");
      label.textContent = unmet ? t("blocked", "未完成") : t("done", "已完成");
      svg.append(label);
    }
  }

  // nodes
  for (const task of team.tasks) {
    const p = pos.get(task.id);
    const g = document.createElementNS(svgNS, "g");
    g.setAttribute("class", "node");
    g.setAttribute("tabindex", "0");
    g.setAttribute("role", "button");
    const dim =
      highlightedUpstream &&
      highlightedUpstream !== task.id &&
      !upstream.has(task.id);
    if (dim) g.setAttribute("class", "node dim");
    if (selectedTaskId === task.id) g.setAttribute("class", "node selected");

    const rect = document.createElementNS(svgNS, "rect");
    rect.setAttribute("x", p.x);
    rect.setAttribute("y", p.y);
    rect.setAttribute("width", NODE_W);
    rect.setAttribute("height", NODE_H);
    rect.setAttribute("rx", 8);
    rect.setAttribute("class", "st-" + task.status);
    g.append(rect);

    const title = document.createElementNS(svgNS, "text");
    title.setAttribute("x", p.x + 10);
    title.setAttribute("y", p.y + 19);
    title.setAttribute("font-size", "12");
    title.setAttribute("font-weight", "600");
    title.textContent = `${task.id} · ${
      task.subject.length > 22 ? task.subject.slice(0, 21) + "…" : task.subject
    }`;
    g.append(title);

    const who = task.assignee
      ? memberName(team, task.assignee)
      : t("unassigned", "未分配");
    const sub = document.createElementNS(svgNS, "text");
    sub.setAttribute("x", p.x + 10);
    sub.setAttribute("y", p.y + 36);
    sub.setAttribute("font-size", "10.5");
    sub.setAttribute("opacity", "0.8");
    sub.textContent = `${who} · ${
      (STATUS_LABELS[task.status] ?? [task.status])[0]
    }`;
    g.append(sub);

    const activate = () => {
      selectedTaskId = task.id;
      highlightedUpstream = task.id;
      draw();
    };
    g.addEventListener("click", activate);
    g.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        activate();
      }
    });
    svg.append(g);
  }

  return node("div", { class: "atb-dag atb-dag-wrap" }, svg);
}

// --- render: detail drawer --------------------------------------------------------

function renderDrawer(team) {
  const task = team.tasks.find((x) => x.id === selectedTaskId);
  if (!task) return null;
  const blocked = task.dependencies.filter((d) => {
    const dep = team.tasks.find((x) => x.id === d);
    return dep && dep.status !== "completed";
  });
  const member = task.assignee
    ? team.members.find((m) => m.id === task.assignee)
    : undefined;
  const deliverable =
    task.deliverable ??
    (member && member.output && member.output.includes("DELIVERABLE:")
      ? member.output
          .slice(member.output.lastIndexOf("DELIVERABLE:") + 12)
          .trim()
      : null);
  const log = member?.output ?? task.output ?? "";
  return node(
    "div",
    { class: "atb-drawer" },
    node("h3", {}, `${task.id} — ${task.subject}`, " ", badge(task.status)),
    task.dependencies.length
      ? node(
          "p",
          { class: "atb-meta" },
          t("Depends on: ", "依赖：") +
            task.dependencies.join(", ") +
            (blocked.length
              ? " · " + t("unfinished: ", "未完成：") + blocked.join(", ")
              : " · " + t("all satisfied", "全部满足")),
        )
      : node(
          "p",
          { class: "atb-meta" },
          t("No upstream dependencies.", "无前置依赖。"),
        ),
    member
      ? node(
          "p",
          { class: "atb-meta" },
          t("Assignee: ", "负责子代理：") +
            member.role +
            (member.id && !member.id.startsWith("pending-")
              ? " · session " + member.id
              : "") +
            (task.deliverable
              ? " · " + t("deliverable captured", "已捕获交付产物")
              : ""),
        )
      : null,
    deliverable ? node("h3", {}, t("Deliverable", "交付产物")) : null,
    deliverable ? node("pre", {}, deliverable) : null,
    log ? node("h3", {}, t("Run log", "运行日志")) : null,
    log ? node("pre", {}, log.slice(-8000)) : null,
    !deliverable && !log
      ? node(
          "p",
          { class: "atb-empty" },
          t(
            "No output captured for this task yet.",
            "该任务暂无捕获到的输出。",
          ),
        )
      : null,
  );
}

// --- page ----------------------------------------------------------------------

const main = node("main", { class: "atb-page" });
document.body.replaceChildren(main);

// Built once: title bar + the launch form. Neither is ever replaced, so the
// 2s poll never steals focus or drops IME state from the inputs.
const phaseEl = node("span", { class: "atb-meta" });
const header = node(
  "header",
  { class: "atb-header" },
  node("img", { src: "./icon.svg", alt: "" }),
  node("h1", {}, t("Agent Teams Board", "任务树与依赖看板")),
  phaseEl,
);
const launchRow = node(
  "div",
  { class: "atb-launch" },
  launchInput,
  reviewerInput,
  launchButton,
  launchErrorEl,
);
const teamPickerSlot = node("div", { class: "atb-teampick" });
const dataZone = node("div");
const footEl = node("div");
main.replaceChildren(header, launchRow, teamPickerSlot, dataZone, footEl);

function draw() {
  const team = findTeam();
  phaseEl.textContent = team
    ? team.phase === "running"
      ? t("running", "运行中")
      : team.phase === "done"
        ? t("done", "已结束")
        : t("failed", "失败")
    : "";

  const picker = teamPickerSlot.firstChild;
  if (teams.length) {
    const pick =
      picker ??
      node("select", {
        "aria-label": t("Team run", "评审运行"),
        onchange: () => {
          selectedTeamId = pick.value;
          selectedTaskId = null;
          highlightedUpstream = null;
          draw();
        },
      });
    const want = teams.map((x) =>
      node("option", { value: x.id }, `${x.title} · ${clock(x.createdAt)}`),
    );
    // Rebuild the option list in one pass: appending on every refresh kept
    // growing a duplicate set of options.
    pick.replaceChildren(...want);
    pick.value = selectedTeamId ?? teams[teams.length - 1].id;
    if (!picker) teamPickerSlot.append(pick);
  } else if (picker) {
    picker.remove();
  }

  dataZone.replaceChildren(
    team
      ? node(
          "div",
          { class: "atb-columns" },
          node(
            "div",
            { class: "atb-panel" },
            node("h2", {}, t("Reviewer activity", "评审实时活动流")),
            renderMembers(team),
            renderFeed(team),
          ),
          node(
            "div",
            { class: "atb-panel" },
            node("h2", {}, t("Task tree & dependency DAG", "任务树与依赖 DAG")),
            renderDag(team),
            renderDrawer(team),
          ),
        )
      : node(
          "p",
          { class: "atb-empty" },
          t(
            "Place the checkout in the reviewer’s workspaces folder, then start a review. The summary runs after all four reports are delivered.",
            "将代码副本放在评审 Agent 的 workspaces 目录后发起评审。四份报告齐备后生成汇总。",
          ),
        ),
  );
  footEl.replaceChildren(
    loadError
      ? node("p", { class: "atb-empty", role: "alert" }, loadError)
      : document.createDocumentFragment(),
  );
}

async function refresh() {
  try {
    const data = await api("/teams");
    // A malformed 200 body must never wipe the board: keep the previous
    // snapshot instead of replacing it with an empty list.
    if (Array.isArray(data.teams)) {
      teams = data.teams
        .slice()
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      if (!selectedTeamId && teams.length)
        selectedTeamId = teams[teams.length - 1].id;
      if (selectedTeamId && !teams.some((x) => x.id === selectedTeamId))
        selectedTeamId = teams.length ? teams[teams.length - 1].id : null;
    }
    loadError = "";
  } catch (err) {
    loadError = err.message || String(err);
  }
  draw();
}

const running = () => findTeam()?.phase === "running";

setInterval(() => {
  if (!document.hidden && (!findTeam() || running())) void refresh();
}, 2000);
window.addEventListener("focus", () => void refresh());
void refresh();
