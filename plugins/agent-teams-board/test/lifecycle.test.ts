import * as fs from "fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  WorkbenchHost,
  WorkbenchRecord,
  WorkbenchResult,
} from "@prismshadow/penguin-server/plugin";
import workbench from "../workbenches/agent-teams-board/index";

const project = "other_project";
const reviewer = "reviewer";
const repoUrl = "https://example.com/owner/fixture.git";
const cleanup: (() => Promise<void>)[] = [];

beforeEach(() => {
  vi.stubEnv(
    "PENGUIN_CORE",
    fileURLToPath(new URL("./fixtures/core.mjs", import.meta.url)),
  );
});
afterEach(async () => {
  for (const finish of cleanup.splice(0).reverse()) await finish();
  vi.unstubAllEnvs();
});

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agent-teams-test-"));
  const agent = path.join(root, "projects", project, "agents");
  const reviewerDir = path.join(agent, reviewer, "agent_state");
  const dataDir = path.join(agent, "owner", "app", "data", "teams");
  await fs.mkdir(reviewerDir, { recursive: true });
  const checkout = path.join(agent, reviewer, "workspaces", "fixture");
  await fs.mkdir(path.join(checkout, "src", "internal"), { recursive: true });
  await fs.writeFile(path.join(checkout, "README.md"), "Synthetic repository");
  await fs.writeFile(
    path.join(checkout, "src", "internal", "worker.ts"),
    "export const worker = true;",
  );
  await fs.writeFile(
    path.join(reviewerDir, "system_config.yaml"),
    "system_prompt: fixture\ntools:\n  builtin:\n    - name: read_file\n",
  );
  const streams = new Map<string, (record: WorkbenchRecord) => void>();
  const result = new Map<string, WorkbenchResult>();
  const prompts = new Map<string, string>();
  let nextSession = 0;
  let dispose = () => {};
  let legacy: unknown = null;
  const host: WorkbenchHost = {
    listAgents: () => [{ agentId: "owner" }, { agentId: reviewer }],
    createSession: vi.fn(async () => ({
      sessionId: `session-${++nextSession}`,
    })),
    run: vi.fn(async (sessionId, [{ text }]) => {
      prompts.set(sessionId, text);
      result.set(sessionId, { status: "running", text: "", error: null });
      return { sessionId, queued: false };
    }),
    dataPaths: () => ({ dataDir, cacheDir: root, stateDir: root }),
    socketPath: () => path.join(root, "test.sock"),
    sessionStatus: (sessionId) => result.get(sessionId)?.status ?? "idle",
    sessionTitle: () => null,
    sessionResult: async (sessionId) =>
      result.get(sessionId) ?? {
        status: "failed",
        text: "",
        error: "The task ended without an answer.",
      },
    subscribe(sessionId, listener) {
      streams.set(sessionId, listener);
      return () => {
        streams.delete(sessionId);
      };
    },
    getState: () => legacy,
    setState: async () => {},
    log: () => {},
  };
  cleanup.push(async () => {
    dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const open = () => {
    dispose();
    return workbench.modules.Workbench.create({
      use: { host },
      effect: (fn) => {
        dispose = fn;
      },
    }).api.main;
  };
  let main = open();
  return {
    host,
    result,
    prompts,
    streams,
    reviewerDir,
    checkout,
    dataDir,
    close: () => dispose(),
    reload: () => {
      main = open();
    },
    legacy: (value: unknown) => {
      legacy = value;
    },
    launch: () =>
      main.handle({
        path: "/launch",
        method: "POST",
        headers: {},
        query: {},
        body: { repoUrl, reviewerAgentId: reviewer },
      }),
    get: (id: string) =>
      main.handle({
        path: "/teams/" + id,
        method: "GET",
        headers: {},
        query: {},
        body: null,
      }),
    settle(sessionId: string, message: string, attributed = true) {
      const id = prompts.get(sessionId)!.match(/REVIEW-ID: (\S+)/)?.[1];
      result.set(sessionId, {
        status: "completed",
        error: null,
        text: attributed
          ? `REVIEW-ID: ${id}\nDELIVERABLE: ${message}`
          : message,
      });
    },
  };
}

describe("stock workbench review sessions", () => {
  it("recovers four reports and dispatches one summary across concurrent reads and reload", async () => {
    const f = await fixture();
    const launch = await f.launch();
    expect(launch.status).toBe(202);
    const { teamId } = launch.body as { teamId: string };
    const initial = await f.get(teamId);
    expect(initial.body).toMatchObject({
      team: {
        phase: "running",
        tasks: [
          { status: "in_progress" },
          { status: "in_progress" },
          { status: "in_progress" },
          { status: "in_progress" },
          { status: "waiting_on_dependencies", assignee: null },
        ],
      },
    });
    expect(f.host.createSession).toHaveBeenCalledTimes(4);
    for (const call of vi.mocked(f.host.createSession).mock.calls)
      expect(call).toEqual([{ agentId: reviewer, approvalMode: "deny-all" }]);
    f.close();
    Array.from(f.prompts.keys()).forEach((id, i) =>
      f.settle(id, "Report " + i),
    );
    f.reload();
    await Promise.all([f.get(teamId), f.get(teamId), f.get(teamId)]);
    expect(f.host.run).toHaveBeenCalledTimes(5);
    expect(f.prompts.get("session-5")).toContain("Report 3");
    expect(f.prompts.get("session-5")).toContain("Use no tools.");
    const grants = await fs.readdir(
      path.join(f.reviewerDir, "hooks/agent-teams-board-review-reads/sessions"),
    );
    expect(grants).toEqual([]);
    f.reload();
    f.settle("session-5", "Summary");
    const completed = await f.get(teamId);
    expect(completed.body).toMatchObject({
      team: {
        phase: "done",
        tasks: [
          { deliverable: "Report 0" },
          { deliverable: "Report 1" },
          { deliverable: "Report 2" },
          { deliverable: "Report 3" },
          { deliverable: "Summary" },
        ],
      },
    });
    expect(f.host.run).toHaveBeenCalledTimes(5);
  });

  it("shares a bounded source inventory and records it only in reviewer grants", async () => {
    const f = await fixture();
    await fs.mkdir(path.join(f.checkout, ".git"));
    await fs.writeFile(path.join(f.checkout, ".git", "config.json"), "{}");
    await fs.writeFile(path.join(f.checkout, "src", "credentials.json"), "{}");
    await fs.symlink(
      "src/internal/worker.ts",
      path.join(f.checkout, "linked.ts"),
      "file",
    );
    const { teamId } = (await f.launch()).body as { teamId: string };
    await f.get(teamId);
    const inventory = ["README.md", path.join("src", "internal", "worker.ts")];
    for (const [id, prompt] of f.prompts) {
      expect(prompt).toContain(
        "SOURCE INVENTORY: " + JSON.stringify(inventory),
      );
      const grant = await fs.readFile(
        path.join(
          f.reviewerDir,
          "hooks",
          "agent-teams-board-review-reads",
          "sessions",
          id + ".json",
        ),
        "utf8",
      );
      expect(JSON.parse(grant).sourceFiles).toEqual(inventory);
    }
  });

  it("closes the summary gate when an answer has no attributable deliverable", async () => {
    const f = await fixture();
    const { teamId } = (await f.launch()).body as { teamId: string };
    await f.get(teamId);
    f.settle("session-1", "DELIVERABLE: unrelated", false);
    expect((await f.get(teamId)).body).toMatchObject({
      team: {
        tasks: [{ status: "failed" }, {}, {}, {}, { status: "cancelled" }],
      },
    });
    expect(f.host.run).toHaveBeenCalledTimes(4);
  });

  it("can dispatch a saved session before a native dispatch was claimed", async () => {
    const f = await fixture();
    const { teamId } = (await f.launch()).body as { teamId: string };
    f.close();
    const run = path.join(f.dataDir, "reviews", teamId);
    await fs.writeFile(path.join(run, "t1.claim"), "");
    await fs.writeFile(
      path.join(run, "t1.session.json"),
      JSON.stringify({
        sessionId: "prepared",
        createdAt: new Date().toISOString(),
      }),
    );
    f.reload();
    await f.get(teamId);
    expect(f.host.createSession).toHaveBeenCalledTimes(3);
    expect(f.prompts.has("prepared")).toBe(true);
    expect(f.host.run).toHaveBeenCalledTimes(4);
  });

  it("never replays an ambiguous dispatch, and explains an interrupted start", async () => {
    const f = await fixture();
    const { teamId } = (await f.launch()).body as { teamId: string };
    f.close();
    const run = path.join(f.dataDir, "reviews", teamId);
    await fs.writeFile(path.join(run, "t1.claim"), "");
    const dispatch = path.join(run, "t1.dispatch");
    await fs.writeFile(dispatch, "");
    await fs.utimes(dispatch, 0, 0);
    await fs.writeFile(
      path.join(run, "t1.session.json"),
      JSON.stringify({
        sessionId: "ambiguous",
        createdAt: new Date().toISOString(),
      }),
    );
    f.reload();
    const response = await f.get(teamId);
    expect(response.body).toMatchObject({
      team: {
        tasks: [
          {
            status: "failed",
            output: "The turn could not be confirmed after an interruption.",
          },
          {},
          {},
          {},
          { status: "cancelled" },
        ],
      },
    });
    expect(f.prompts.has("ambiguous")).toBe(false);
  });

  it("refuses a reviewer with another pre-tool hook without touching that hook", async () => {
    const f = await fixture();
    const hooks = path.join(f.reviewerDir, "hooks", "existing");
    await fs.mkdir(hooks, { recursive: true });
    const manifest = JSON.stringify({
      pre_tool_use: [{ command: "existing.cjs" }],
    });
    await fs.writeFile(path.join(hooks, "hooks.json"), manifest);
    expect(await f.launch()).toMatchObject({
      status: 400,
      body: {
        error: "Choose a dedicated reviewer without other active hooks.",
      },
    });
    expect(await fs.readFile(path.join(hooks, "hooks.json"), "utf8")).toBe(
      manifest,
    );
    expect(await fs.readdir(path.dirname(hooks))).toEqual(["existing"]);
    expect(f.host.run).not.toHaveBeenCalled();
  });
});
