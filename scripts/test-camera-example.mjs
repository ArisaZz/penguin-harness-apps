import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { once } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { rolldown } from "rolldown";

const source = fileURLToPath(
  new URL(
    "../plugins/camera-trajectory/workbenches/camera-trajectory/",
    import.meta.url,
  ),
);
const sample = Buffer.from(
  await readFile(join(source, "ui/example.mp4.b64"), "utf8"),
  "base64",
);
const temp = await mkdtemp(join(tmpdir(), "camera-example-"));
const entry = join(temp, "entry.mjs");
const bundle = await rolldown({
  input: join(source, "index.ts"),
  platform: "node",
});
await bundle.write({ file: entry, format: "esm" });
await bundle.close();
await symlink(join(source, "tools"), join(temp, "tools"), "dir");
const { default: plugin } = await import(pathToFileURL(entry));
let agentAttempts = 0;
let dispose;
const logs = [];
const storage = join(temp, "data");
const { api } = plugin.modules.Workbench.create({
  use: {
    host: {
      dataPaths: () => ({
        dataDir: storage,
        cacheDir: storage,
        stateDir: storage,
      }),
      log: (message) => logs.push(message),
      async createSession() {
        agentAttempts++;
        throw new Error("No default model configured (browser fixture)");
      },
    },
  },
  effect: (callback) => {
    dispose = callback;
  },
});

const mime = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
};
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://localhost");
    if (url.pathname.startsWith("/api/")) {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const result = await api.main.handle({
        method: request.method,
        path: url.pathname.slice(4),
        query: Object.fromEntries(url.searchParams),
        headers: request.headers,
        body: null,
        bytes: Buffer.concat(chunks),
      });
      response.writeHead(
        result.status ?? 200,
        result.headers ?? { "content-type": "application/json" },
      );
      if (result.stream) await pipeline(result.stream, response);
      else
        response.end(
          result.bytes ??
            (typeof result.body === "string"
              ? result.body
              : JSON.stringify(result.body)),
        );
    } else if (url.pathname.startsWith("/ui/")) {
      const file = basename(url.pathname);
      response.setHeader("content-type", mime[extname(file)] ?? "text/plain");
      response.end(await readFile(join(source, "ui", file)));
    } else {
      response.writeHead(404).end();
    }
  } catch (error) {
    if (!response.headersSent)
      response.writeHead(500, { "content-type": "text/plain" });
    response.end(String(error));
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
let browser;
try {
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    locale: "zh-CN",
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const crashes = [];
  page.on("pageerror", (error) => crashes.push(error.message));
  await page.goto(origin + "/ui/index.html");
  await page.getByText("Python 依赖已就绪。", { exact: false }).waitFor();
  const submit = async (action) => {
    const response = page.waitForResponse(
      (event) =>
        event.request().method() === "POST" &&
        new URL(event.url()).pathname === "/api/jobs",
    );
    await action();
    const created = await response;
    assert.equal(created.status(), 202);
    const { jobs } = await (
      await context.request.get(origin + "/api/jobs")
    ).json();
    return { id: jobs[0].id, query: new URL(created.url()).searchParams };
  };
  const download = async (id) => {
    const link = page.locator(`a[href$="/${id}/trajectory?download=1"]`);
    await link.waitFor({ timeout: 35000 });
    await page.locator(".camera-3d-frame[data-frame='0']").waitFor();
    assert.ok(await page.locator("canvas.camera-3d").isVisible());
    await page.locator("canvas.camera-3d").focus();
    await page.keyboard.press("ArrowRight");
    await page.locator(".camera-3d-frame[data-frame='1']").waitFor();
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      link.click(),
    ]);
    const json = JSON.parse(await readFile(await file.path(), "utf8"));
    assert.equal(file.suggestedFilename(), "trajectory.json");
    assert.equal(json.frames.length, 100);
    assert.equal(json.primary_output, "world");
  };
  const completed = async (id) => {
    const url = origin + "/api/jobs/" + id;
    for (let i = 0; i < 200; i++) {
      const job = await (await context.request.get(url)).json();
      if (job.status === "completed") return job;
      if (job.status === "failed")
        throw new Error(JSON.stringify(job.failure ?? job.error));
      await delay(150);
    }
    throw new Error("Timed out waiting for the camera job");
  };

  const demo = await submit(() =>
    page.getByRole("button", { name: "用示例片段试试" }).click(),
  );
  assert.equal(demo.query.get("mode"), "local");
  assert.equal(demo.query.get("blend"), "0");
  await download(demo.id);
  assert.equal((await completed(demo.id)).mode, "local");
  assert.equal(agentAttempts, 0);

  const input = page.locator('input[name="movie"]');
  await input.setInputFiles({
    name: "agent-sample.mp4",
    mimeType: "video/mp4",
    buffer: sample,
  });
  const fallback = await submit(() =>
    page.locator('button[type="submit"][value="agent"]').click(),
  );
  assert.equal(fallback.query.get("mode"), "agent");
  const fallbackJob = await completed(fallback.id);
  await page
    .locator(".camera-fallback")
    .getByText(/已改用本地反求.*Agent 会话.*No default model/)
    .waitFor();
  assert.equal(fallbackJob.mode, "local");
  assert.equal(fallbackJob.agentFallback.stage, "agent-session");
  assert.equal(agentAttempts, 1);
  await download(fallback.id);

  await input.setInputFiles({
    name: "truncated.mp4",
    mimeType: "video/mp4",
    buffer: sample.subarray(0, 36),
  });
  const failed = await submit(() =>
    page.locator('button[type="submit"][value="local"]').click(),
  );
  await page
    .locator(".camera-status.error")
    .getByText(/轨迹反求.*退出码 1.*no readable stream/)
    .waitFor();
  const failedJob = await (
    await context.request.get(origin + "/api/jobs/" + failed.id)
  ).json();
  assert.equal(failedJob.failure.exitCode, 1);
  assert.deepEqual(crashes, []);
  console.log(
    "Sample → local trajectory → 3D → JSON, unavailable Agent fallback and subprocess diagnostics verified.",
  );
} catch (error) {
  console.error(logs.join("\n"));
  throw error;
} finally {
  await browser?.close();
  dispose?.();
  await new Promise((resolve) => server.close(resolve));
  await rm(temp, { recursive: true, force: true });
}
