import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type {
  WorkbenchPackage,
  WorkbenchRequest,
  WorkbenchResponse,
} from "@prismshadow/penguin-server/plugin";
import {
  cameraPrompt,
  runCameraSession,
  type AgentProgress,
  type Command,
} from "./agent.js";
import { cameraEnvironment } from "./environment.js";
import { atomicJson, readJson } from "./storage.js";

const run = promisify(execFile);
const handlerDir = path.dirname(fileURLToPath(import.meta.url));
const sourceTools = path.join(handlerDir, "tools");
const tools = existsSync(sourceTools)
  ? sourceTools
  : path.resolve(handlerDir, "..", "..", "tools");
const maxUpload = 48 * 1024 * 1024;
const maxFrames = 3000;
const maxSequenceBytes = 1024 * 1024 * 1024;
const variants = ["views-review", "views-metric", "movie"] as const;
type Variant = (typeof variants)[number];
type Intrinsics = Record<
  "width" | "height" | "fx" | "fy" | "cx" | "cy" | "fps",
  number
>;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const media = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
} as const;
type Container = keyof typeof media;
type Status =
  | "queued"
  | "tracking"
  | "agent-running"
  | "checking"
  | "exporting"
  | "completed"
  | "cancelled"
  | "failed";
type BlendStatus = "available" | "queued" | "failed" | "absent";
const blendModes = ["world", "subject"] as const;
type BlendMode = (typeof blendModes)[number];

function readBlendMode(value: string | undefined) {
  const mode = value ?? "world";
  return blendModes.find((candidate) => candidate === mode);
}

function newBlends(mode?: BlendMode): Record<BlendMode, BlendStatus> {
  return {
    world: mode === "world" ? "queued" : "absent",
    subject: mode === "subject" ? "queued" : "absent",
  };
}

function blendFile(mode: BlendMode) {
  return mode === "world" ? "camera-world.blend" : "camera.blend";
}

interface Summary {
  frames: number;
  world_status?: "observable" | "unobservable";
  fps: number;
  duration_s: number;
  latency_ms: number;
  wall_latency_ms: number;
  background_residual_px: number | null;
  background_coverage: number;
  subject_coverage: number;
  pose_coverage: number;
  rotation_high_frequency_deg2: number | null;
  shots: number;
  intrinsics: { estimated?: boolean; width: number; height: number };
  lens?: {
    source: "ground-vanishing-points" | "default-35mm";
    confidence: number;
    focal_mm_equivalent: number;
    principal_point_estimated: boolean;
    principal_x_px: number;
    principal_y_px: number;
  };
}

interface Job {
  id: string;
  name: string;
  createdAt: string;
  height: number;
  container: Container | "png";
  variant?: Variant;
  frameCount?: number;
  status: Status;
  blends: Record<BlendMode, BlendStatus>;
  mode?: "local" | "agent";
  agent?: AgentProgress;
  summary?: Summary;
  error?: string;
  blendError?: string;
  failure?: Failure;
  exportFailure?: Failure;
  agentFallback?: Failure;
  canCancel?: boolean;
  progress?: Progress;
}

type Work = { job: Job; exportOnly: boolean };
const stages = [
  "decode",
  "foreground",
  "geometry",
  "temporal",
  "export",
] as const;
type Stage = (typeof stages)[number];
type Progress = Partial<Record<Stage, number | null>>;
type Upload = {
  job: Job;
  intrinsics: Intrinsics;
  next: number;
  bytes: number;
  busy: boolean;
  touched: number;
};

function parseIntrinsics(
  bytes: Uint8Array | undefined,
): Intrinsics | undefined {
  if (!bytes?.length || bytes.length > 16384) return;
  const parsed = JSON.parse(new TextDecoder().decode(bytes));
  const keys = ["width", "height", "fx", "fy", "cx", "cy", "fps"] as const;
  if (!parsed || keys.some((key) => !Number.isFinite(parsed[key]))) return;
  const result = Object.fromEntries(
    keys.map((key) => [key, parsed[key]]),
  ) as Intrinsics;
  const { width, height, fx, fy, cx, cy, fps } = result;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 16 ||
    height < 16 ||
    width * height > 3840 * 2160 ||
    fx <= 0 ||
    fy <= 0 ||
    cx < 0 ||
    cy < 0 ||
    cx > width ||
    cy > height ||
    fps < 1 ||
    fps > 240
  )
    return;
  return result;
}

function frameName(index: number) {
  return String(index).padStart(5, "0") + ".png";
}

function pngMatches(bytes: Uint8Array, { width, height }: Intrinsics) {
  const header = Buffer.from(bytes.subarray(0, 24));
  return (
    header.length === 24 &&
    header.subarray(0, 8).equals(pngSignature) &&
    header.readUInt32BE(8) === 13 &&
    header.toString("ascii", 12, 16) === "IHDR" &&
    header.readUInt32BE(16) === width &&
    header.readUInt32BE(20) === height
  );
}

function containerOf(bytes: Uint8Array, name: string): Container | undefined {
  const header = Buffer.from(bytes.subarray(0, 16));
  if (header.length < 12) return;
  if (header.readUInt32BE(0) === 0x1a45dfa3) return "webm";
  if (
    ["ftyp", "moov", "mdat", "wide", "free"].includes(
      header.toString("ascii", 4, 8),
    )
  ) {
    return name.toLowerCase().endsWith(".mov") ? "mov" : "mp4";
  }
}

async function sendFile(
  file: string,
  contentType: string,
  request: WorkbenchRequest,
  download?: string,
): Promise<WorkbenchResponse> {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return { status: 404, body: { error: "artifact_missing" } };
  }
  const info = await handle.stat();
  if (!info.isFile()) {
    await handle.close();
    return { status: 404, body: { error: "artifact_missing" } };
  }
  const headers: Record<string, string> = {
    "content-type": contentType,
    "content-length": String(info.size),
    "accept-ranges": "bytes",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
  };
  if (download)
    headers["content-disposition"] = 'attachment; filename="' + download + '"';
  let start = 0;
  let end = info.size - 1;
  const range = request.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match && (match[1] || match[2])) {
      start = match[1]
        ? Number(match[1])
        : Math.max(0, info.size - Number(match[2]));
      end = match[1] && match[2] ? Math.min(Number(match[2]), end) : end;
    } else {
      start = info.size;
    }
    if (start > end || !Number.isSafeInteger(start)) {
      await handle.close();
      return {
        status: 416,
        headers: { "content-range": "bytes */" + info.size },
      };
    }
    headers["content-range"] = "bytes " + start + "-" + end + "/" + info.size;
    headers["content-length"] = String(end - start + 1);
  }
  if (request.method === "HEAD" || info.size === 0) {
    await handle.close();
    return { status: range ? 206 : 200, headers, bytes: new Uint8Array() };
  }
  return {
    status: range ? 206 : 200,
    headers,
    stream: handle.createReadStream({ start, end }),
  };
}

type Failure = {
  stage: "environment" | "agent-session" | "tracking" | "checking" | "export";
  detail: string;
  exitCode?: number;
  signal?: string;
};

function failure(stage: Failure["stage"], error: unknown): Failure {
  const processError = error as { code?: unknown; signal?: unknown } | null;
  return {
    stage,
    detail: describe(error),
    exitCode:
      typeof processError?.code === "number" ? processError.code : undefined,
    signal:
      typeof processError?.signal === "string"
        ? processError.signal
        : undefined,
  };
}

function describe(reason: unknown) {
  if (!(reason instanceof Error)) return String(reason).slice(0, 450);
  const subprocess = reason as Error & {
    code?: string;
    stderr?: string;
    stdout?: string;
  };
  if (subprocess.code === "ENOENT") return "executable_missing";
  const detail = (subprocess.stderr?.trim() || subprocess.stdout || "")
    .trim()
    .split("\n")
    .filter((line) => line.trim() && !line.startsWith("CAMERA_PROGRESS "))
    .at(-1);
  return (detail || reason.message).slice(0, 450);
}

export default {
  modules: {
    Workbench: {
      create(ctx) {
        const host = ctx.use.host;
        const { dataDir } = host.dataPaths();
        const root = path.join(dataDir, "jobs");
        const environment = {
          ...process.env,
          CUDA_VISIBLE_DEVICES: "",
          OPENBLAS_NUM_THREADS: "1",
          OMP_NUM_THREADS: "1",
          PYTHONDONTWRITEBYTECODE: "1",
        };
        const runtime = cameraEnvironment(host, dataDir, tools, environment);
        const queue: Work[] = [];
        const owned = new Set<string>();
        const agentFeeds = new Map<string, AgentProgress>();
        const uploads = new Map<string, Upload>();
        let active = false;
        let disposed = false;
        let controller: AbortController | undefined;
        let current: Work | undefined;
        let progress: Progress = {};

        function jobDir(id: string) {
          return path.join(root, id);
        }

        async function save(job: Job) {
          await atomicJson(path.join(jobDir(job.id), "job.json"), job);
        }

        async function find(id: string): Promise<Job | undefined> {
          if (!idPattern.test(id)) return;
          try {
            if (!(await lstat(jobDir(id))).isDirectory()) return;
            const { blend, ...stored } = (await readJson(
              path.join(jobDir(id), "job.json"),
            )) as Job & { blend?: BlendStatus };
            const job: Job = {
              ...stored,
              blends: stored.blends ?? {
                world: "absent",
                subject: blend ?? "absent",
              },
            };
            if (
              job.id !== id ||
              (job.container !== "png" && !Object.hasOwn(media, job.container))
            )
              return;
            if (
              !owned.has(id) &&
              !["completed", "failed", "cancelled"].includes(job.status)
            ) {
              return { ...job, status: "failed", error: "interrupted" };
            }
            const interrupted = blendModes.find(
              (mode) => job.blends[mode] === "queued",
            );
            if (!owned.has(id) && interrupted) {
              job.blends[interrupted] = "failed";
              job.blendError = "interrupted";
            }
            return {
              ...job,
              canCancel:
                queue.some((work) => work.job.id === id) ||
                (current?.job.id === id &&
                  current.job.mode !== "agent" &&
                  !controller?.signal.aborted),
              ...(current?.job.id === id ? { progress } : {}),
            };
          } catch {
            return;
          }
        }

        async function command(
          [program, ...args]: Command,
          cwd: string,
          report = false,
        ) {
          const result = run(program, args, {
            cwd,
            env: environment,
            signal: controller?.signal,
            timeout: 180_000,
            maxBuffer: 512 * 1024,
            encoding: "utf8",
          });
          if (report)
            for (const stream of [result.child.stderr, result.child.stdout]) {
              let pending = "";
              stream?.setEncoding("utf8").on("data", (chunk: string) => {
                const lines = (pending + chunk).split("\n");
                pending = lines.pop()!.slice(-4096);
                for (const line of lines) {
                  if (!line.startsWith("CAMERA_PROGRESS ")) continue;
                  try {
                    const { phase, percent } = JSON.parse(line.slice(16)) as {
                      phase: Stage;
                      percent: number | null;
                    };
                    if (
                      stages.includes(phase) &&
                      (percent === null ||
                        (Number.isInteger(percent) &&
                          percent >= 0 &&
                          percent <= 100))
                    )
                      progress[phase] = percent;
                  } catch {
                    /* Ignore incomplete or unrelated process output. */
                  }
                }
              });
            }
          return result;
        }

        function cancelled() {
          return (
            controller?.signal.reason instanceof Error &&
            controller.signal.reason.message === "job_cancelled"
          );
        }

        function trackCommand(python: string, job: Job, dir: string): Command {
          return [
            python,
            "-B",
            path.join(tools, "track.py"),
            ...(job.container === "png"
              ? [
                  "--images",
                  path.join(dir, "images"),
                  "--intrinsics",
                  path.join(dir, "intrinsics.json"),
                  "--variant",
                  job.variant!,
                ]
              : ["--video", path.join(dir, "input." + job.container)]),
            "--subject-height",
            String(job.height),
            "--max-frames",
            String(maxFrames + 1),
            ...(job.mode !== "agent" ? ["--progress"] : []),
            "--out",
            path.join(dir, "trajectory.json"),
          ];
        }

        function verifyCommand(python: string, dir: string): Command {
          return [
            python,
            "-B",
            path.join(tools, "verify_trajectory.py"),
            path.join(dir, "trajectory.json"),
          ];
        }

        function blendCommand(
          dir: string,
          mode: BlendMode,
          progress = false,
        ): Command {
          return [
            runtime.blender(),
            "-b",
            "--threads",
            "2",
            "--python-exit-code",
            "1",
            "-P",
            path.join(tools, "blender_export.py"),
            "--",
            "--trajectory",
            path.join(dir, "trajectory.json"),
            "--mode",
            mode,
            "--blend",
            path.join(dir, blendFile(mode)),
            ...(progress ? ["--progress"] : []),
          ];
        }

        async function localArtifact(file: string) {
          const parent = await lstat(path.dirname(file));
          const stat = await lstat(file).catch(() => undefined);
          if (!parent.isDirectory() || !stat?.isFile() || stat.size === 0)
            throw new Error(
              file.endsWith(".blend") ? "blend_missing" : "trajectory_missing",
            );
        }

        async function agentCommand(
          job: Job,
          dir: string,
          python: string,
          exportOnly: boolean,
          signal: AbortSignal,
        ) {
          const blendMode = blendModes.find(
            (mode) => job.blends[mode] === "queued",
          );
          const trajectory = path.join(dir, "trajectory.json");
          const prompt = cameraPrompt({
            ...(job.container === "png"
              ? {
                  images: path.join(dir, "images"),
                  intrinsics: path.join(dir, "intrinsics.json"),
                }
              : { video: path.join(dir, "input." + job.container) }),
            height: job.height,
            output: dir,
            trajectory,
            blend: blendMode ? path.join(dir, blendFile(blendMode)) : undefined,
            blendMode,
            maxFrames,
            track: exportOnly ? undefined : trackCommand(python, job, dir),
            verify: verifyCommand(python, dir),
            export: blendMode ? blendCommand(dir, blendMode) : undefined,
          });
          await runCameraSession(
            host,
            job.agent!,
            prompt,
            async (sessionId) => {
              await save(job);
              host.log(
                `Camera trajectory Agent job ${job.id} started session ${sessionId}`,
              );
            },
            signal,
          );
        }

        function queueAgentFeed(job: Job) {
          if (job.mode === "agent") {
            job.agent = { events: [] };
            agentFeeds.set(job.id, job.agent);
          }
        }

        async function* streamAgent(id: string, progress: AgentProgress) {
          let previous = "";
          let heartbeat = 0;
          for (;;) {
            const done = disposed || agentFeeds.get(id) !== progress;
            const next = JSON.stringify({ ...progress, done });
            if (next !== previous) {
              yield `data: ${next}\n\n`;
              previous = next;
              heartbeat = 0;
            } else if (++heartbeat === 50) {
              yield ": keepalive\n\n";
              heartbeat = 0;
            }
            if (done) return;
            await delay(250);
          }
        }

        async function exportBlend(job: Job, mode: BlendMode) {
          const dir = jobDir(job.id);
          job.blends[mode] = "queued";
          delete job.blendError;
          delete job.exportFailure;
          await save(job);
          try {
            if (job.mode === "agent") {
              try {
                await agentCommand(
                  job,
                  dir,
                  await runtime.python(),
                  true,
                  controller!.signal,
                );
                await localArtifact(path.join(dir, blendFile(mode)));
              } catch (error) {
                await fallBackToLocal(job, "export", error);
              }
            }
            if (job.mode !== "agent") {
              progress.export = 0;
              await command(blendCommand(dir, mode, true), dir, true);
            }
            await localArtifact(path.join(dir, blendFile(mode)));
            job.blends[mode] = "available";
          } catch (error) {
            job.blends[mode] = "failed";
            job.exportFailure = failure("export", error);
            job.blendError = cancelled()
              ? "job_cancelled"
              : job.exportFailure.detail;
          }
          await save(job);
          if (job.mode === "agent")
            host.log(
              `Camera trajectory Agent export ${job.id} session ${job.agent?.sessionId ?? "unavailable"}: ${mode}: ${job.blends[mode]}`,
            );
        }

        async function fallBackToLocal(
          job: Job,
          stage: Failure["stage"],
          error: unknown,
        ) {
          controller!.signal.throwIfAborted();
          job.agentFallback = failure(stage, error);
          job.mode = "local";
          job.status = stage === "export" ? job.status : "tracking";
          host.log(
            `Camera trajectory job ${job.id} fell back to local: ${JSON.stringify(job.agentFallback)}`,
          );
          await save(job);
        }

        async function validateTrajectory(python: string, dir: string) {
          await localArtifact(path.join(dir, "trajectory.json"));
          const { stdout } = await command(verifyCommand(python, dir), dir);
          const summary = JSON.parse(stdout) as Summary;
          if (summary.frames > maxFrames) throw new Error("clip_too_long");
          return summary;
        }

        async function runJob({ job, exportOnly }: Work) {
          const dir = jobDir(job.id);
          const blendMode = blendModes.find(
            (mode) => job.blends[mode] === "queued",
          );
          if (exportOnly && blendMode) {
            await exportBlend(job, blendMode);
            return;
          }
          const requestedAgent = job.mode === "agent";
          let stage: Failure["stage"] = "environment";
          try {
            job.status = requestedAgent ? "agent-running" : "tracking";
            await save(job);
            const python = await runtime.python();
            let summary: Summary | undefined;
            if (requestedAgent) {
              stage = "agent-session";
              try {
                await agentCommand(job, dir, python, false, controller!.signal);
                controller!.signal.throwIfAborted();
                stage = "checking";
                summary = await validateTrajectory(python, dir);
              } catch (error) {
                await fallBackToLocal(job, stage, error);
              }
            }
            if (!summary) {
              stage = "tracking";
              await command(trackCommand(python, job, dir), dir, true);
              controller!.signal.throwIfAborted();
              stage = "checking";
              job.status = "checking";
              await save(job);
              summary = await validateTrajectory(python, dir);
            }
            await copyFile(
              path.join(tools, "blender_export.py"),
              path.join(dir, "build_camera_in_blender.py"),
              constants.COPYFILE_EXCL,
            );
            job.summary = summary;
            if (
              blendMode === "world" &&
              summary.world_status !== "observable"
            ) {
              job.blends.world = "absent";
            } else if (blendMode) {
              if (job.mode === "agent") {
                try {
                  await localArtifact(path.join(dir, blendFile(blendMode)));
                  job.blends[blendMode] = "available";
                } catch (error) {
                  job.blends[blendMode] = "failed";
                  job.exportFailure = failure("export", error);
                  job.blendError = job.exportFailure.detail;
                }
              } else {
                job.status = "exporting";
                await exportBlend(job, blendMode);
              }
            }
            job.status = "completed";
          } catch (error) {
            job.status = cancelled() ? "cancelled" : "failed";
            if (!cancelled()) job.failure = failure(stage, error);
            job.error = cancelled() ? "job_cancelled" : job.failure?.detail;
            if (blendMode && job.blends[blendMode] === "queued") {
              job.blends[blendMode] = "failed";
              job.blendError = job.error;
            }
          }
          await save(job);
          if (requestedAgent) {
            const outcome =
              job.status === "completed"
                ? `verified ${job.summary?.frames} frames at ${path.join(dir, "trajectory.json")}, exports ${JSON.stringify(job.blends)}`
                : `failed (${job.error})`;
            host.log(
              `Camera trajectory Agent job ${job.id} session ${job.agent?.sessionId ?? "unavailable"}: ${outcome}`,
            );
          }
        }

        async function work() {
          if (active || disposed) return;
          active = true;
          try {
            while (queue.length && !disposed) {
              const next = queue.shift()!;
              current = next;
              progress = {};
              controller = new AbortController();
              try {
                await runJob(next);
              } catch (error) {
                host.log("Camera trajectory worker: " + describe(error));
              } finally {
                owned.delete(next.job.id);
                agentFeeds.delete(next.job.id);
                controller = undefined;
                current = undefined;
              }
            }
          } finally {
            active = false;
          }
        }

        ctx.effect(() => {
          disposed = true;
          controller?.abort();
          for (const id of uploads.keys())
            void rm(jobDir(id), { recursive: true, force: true }).catch(
              () => undefined,
            );
          uploads.clear();
        });

        async function handleSequence(
          request: WorkbenchRequest,
        ): Promise<WorkbenchResponse> {
          if (request.path === "/sequences" && request.method === "POST") {
            for (const [id, upload] of uploads) {
              if (
                !upload.busy &&
                Date.now() - upload.touched > 30 * 60 * 1000
              ) {
                uploads.delete(id);
                await rm(jobDir(id), { recursive: true, force: true });
              }
            }
            if (uploads.size + owned.size >= 5 || disposed)
              return { status: 429, body: { error: "queue_full" } };
            const frameCount = Number(request.query.count);
            const height = Number(request.query.height);
            const variant = (request.query.variant ||
              "views-review") as Variant;
            const mode = request.query.mode ?? "local";
            const blendMode = readBlendMode(request.query.blendMode);
            if (!blendMode)
              return { status: 400, body: { error: "invalid_blend_mode" } };
            let intrinsics: Intrinsics | undefined;
            try {
              intrinsics = parseIntrinsics(request.bytes);
            } catch {
              /* Invalid JSON. */
            }
            if (
              !intrinsics ||
              !Number.isInteger(frameCount) ||
              frameCount < 2 ||
              frameCount > maxFrames ||
              !variants.includes(variant)
            )
              return { status: 400, body: { error: "invalid_sequence" } };
            if (!Number.isFinite(height) || height < 0.5 || height > 2.5)
              return { status: 400, body: { error: "invalid_height" } };
            if (mode !== "local" && mode !== "agent")
              return { status: 400, body: { error: "invalid_mode" } };
            const name = (request.query.name ?? "")
              .replace(/[\x00-\x1f\x7f/\\]/g, " ")
              .trim()
              .slice(0, 140);
            const job: Job = {
              id: randomUUID(),
              createdAt: new Date().toISOString(),
              name: name || "PNG sequence",
              container: "png",
              variant,
              frameCount,
              height,
              mode,
              status: "queued",
              blends: newBlends(
                request.query.blend === "1" ? blendMode : undefined,
              ),
            };
            const dir = jobDir(job.id);
            const upload = {
              job,
              intrinsics,
              next: 0,
              bytes: 0,
              busy: true,
              touched: Date.now(),
            };
            uploads.set(job.id, upload);
            try {
              await mkdir(path.join(dir, "images"), { recursive: true });
              await atomicJson(path.join(dir, "intrinsics.json"), {
                ...intrinsics,
                estimated: false,
              });
            } catch (error) {
              uploads.delete(job.id);
              await rm(dir, { recursive: true, force: true }).catch(
                () => undefined,
              );
              throw error;
            } finally {
              upload.busy = false;
            }
            return { status: 201, body: { id: job.id } };
          }
          const match = /^\/sequences\/([a-f0-9-]+)(?:\/(\d+))?$/.exec(
            request.path,
          );
          const upload =
            match && idPattern.test(match[1])
              ? uploads.get(match[1])
              : undefined;
          if (!upload) return { status: 404, body: { error: "unknown_job" } };
          if (upload.busy) return { status: 409, body: { error: "job_busy" } };
          const { job, intrinsics } = upload;
          const dir = jobDir(job.id);
          if (request.method === "DELETE" && match?.[2] === undefined) {
            uploads.delete(job.id);
            await rm(dir, { recursive: true, force: true });
            return { status: 200, body: { cancelled: true } };
          }
          upload.busy = true;
          upload.touched = Date.now();
          try {
            if (request.method === "PUT" && match?.[2] !== undefined) {
              if (
                !request.bytes ||
                Number(match[2]) !== upload.next ||
                upload.next >= job.frameCount! ||
                !pngMatches(request.bytes, intrinsics)
              )
                return { status: 400, body: { error: "invalid_png" } };
              if (
                request.bytes.byteLength > maxUpload ||
                upload.bytes + request.bytes.byteLength > maxSequenceBytes
              )
                return { status: 413, body: { error: "sequence_too_large" } };
              const png = path.join(dir, "images", frameName(upload.next));
              await writeFile(png + ".part", request.bytes);
              await rename(png + ".part", png);
              upload.bytes += request.bytes.byteLength;
              upload.next += 1;
              return { status: 200, body: { uploaded: upload.next } };
            }
            if (request.method !== "POST" || match?.[2] !== undefined)
              return { status: 405, body: { error: "method_not_allowed" } };
            if (upload.next !== job.frameCount)
              return { status: 400, body: { error: "invalid_sequence" } };
            owned.add(job.id);
            queueAgentFeed(job);
            try {
              await save(job);
            } catch (error) {
              owned.delete(job.id);
              agentFeeds.delete(job.id);
              throw error;
            }
            uploads.delete(job.id);
            const answer = { ...job };
            queue.push({ job, exportOnly: false });
            void work();
            return { status: 202, body: answer };
          } finally {
            upload.busy = false;
          }
        }

        async function handle(
          request: WorkbenchRequest,
        ): Promise<WorkbenchResponse> {
          if (/^\/sequences(?:\/|$)/.test(request.path))
            return handleSequence(request);
          if (request.path === "/environment" && request.method === "GET") {
            return {
              headers: { "cache-control": "no-store" },
              body: await runtime.inspect(),
            };
          }
          if (
            request.path === "/environment/prepare" &&
            request.method === "POST"
          ) {
            if (!runtime.prepare())
              return {
                status: 409,
                body: { error: "environment_unavailable" },
              };
            return { status: 202, body: { status: "preparing" } };
          }
          if (request.path === "/jobs" && request.method === "GET") {
            await mkdir(root, { recursive: true });
            const entries = await readdir(root, { withFileTypes: true });
            const ids = entries
              .filter((entry) => entry.isDirectory())
              .map((entry) => entry.name);
            const records = (
              await Promise.all(
                ids.filter((id) => idPattern.test(id)).map(find),
              )
            )
              .filter((job): job is Job => job !== undefined)
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
              .slice(0, 50);
            return { body: { jobs: records, maxUpload, maxFrames } };
          }
          if (request.path === "/jobs" && request.method === "POST") {
            if (!request.bytes?.byteLength)
              return { status: 400, body: { error: "select_video" } };
            if (request.bytes.byteLength > maxUpload)
              return { status: 413, body: { error: "file_too_large" } };
            if (owned.size + uploads.size >= 5 || disposed)
              return { status: 429, body: { error: "queue_full" } };
            const name = (request.query.name || "video")
              .replace(/[\x00-\x1f\x7f/\\]/g, " ")
              .trim()
              .slice(0, 140);
            const container = containerOf(request.bytes, name);
            if (!container)
              return { status: 415, body: { error: "unsupported_container" } };
            const height = Number(request.query.height ?? 1.74);
            if (!Number.isFinite(height) || height < 0.5 || height > 2.5) {
              return { status: 400, body: { error: "invalid_height" } };
            }
            const mode = request.query.mode ?? "local";
            const blendMode = readBlendMode(request.query.blendMode);
            if (!blendMode)
              return { status: 400, body: { error: "invalid_blend_mode" } };
            if (mode !== "local" && mode !== "agent")
              return { status: 400, body: { error: "invalid_mode" } };
            const job: Job = {
              id: randomUUID(),
              createdAt: new Date().toISOString(),
              name: name || "video",
              container,
              height,
              mode,
              status: "queued",
              blends: newBlends(
                request.query.blend === "1" ? blendMode : undefined,
              ),
            };
            owned.add(job.id);
            queueAgentFeed(job);
            try {
              await mkdir(jobDir(job.id), { recursive: true });
              await writeFile(
                path.join(jobDir(job.id), "input." + container),
                request.bytes,
                {
                  flag: "wx",
                },
              );
              await save(job);
            } catch (error) {
              owned.delete(job.id);
              agentFeeds.delete(job.id);
              host.log("Camera trajectory upload: " + describe(error));
              return { status: 500, body: { error: "storage_error" } };
            }
            const answer = { ...job };
            queue.push({ job, exportOnly: false });
            void work();
            return { status: 202, body: answer };
          }

          const [id, artifact, extra] = request.path
            .replace(/^\/jobs\//, "")
            .split("/");
          const job = extra ? undefined : await find(id);
          if (!job || !request.path.startsWith("/jobs/"))
            return { status: 404, body: { error: "unknown_job" } };
          const dir = jobDir(id);
          if (artifact === "cancel" && request.method === "POST") {
            const index = queue.findIndex((work) => work.job.id === id);
            if (index >= 0) {
              const [work] = queue.splice(index, 1);
              if (!work.exportOnly) {
                work.job.status = "cancelled";
                work.job.error = "job_cancelled";
              }
              const mode = blendModes.find(
                (candidate) => work.job.blends[candidate] === "queued",
              );
              if (mode) {
                work.job.blends[mode] = "failed";
                work.job.blendError = "job_cancelled";
              }
              try {
                await save(work.job);
              } finally {
                owned.delete(id);
                agentFeeds.delete(id);
              }
            } else if (
              current?.job.id === id &&
              current.job.mode !== "agent" &&
              controller
            ) {
              controller.abort(new Error("job_cancelled"));
            } else {
              return { status: 409, body: { error: "cannot_cancel" } };
            }
            return { status: 202, body: { cancelled: true } };
          }
          if (artifact === "blend" && request.method === "POST") {
            const mode = readBlendMode(request.query.mode);
            if (!mode)
              return { status: 400, body: { error: "invalid_blend_mode" } };
            if (!(await runtime.checkBlender()).version)
              return { status: 409, body: { error: "executable_missing" } };
            if (job.status !== "completed" || owned.has(id))
              return { status: 409, body: { error: "job_busy" } };
            if (mode === "world") {
              let worldStatus = job.summary?.world_status;
              if (worldStatus === undefined) {
                const { world } = await readJson(
                  path.join(dir, "trajectory.json"),
                );
                worldStatus =
                  world?.camera_positions && world?.status !== "unobservable"
                    ? "observable"
                    : "unobservable";
              }
              if (worldStatus !== "observable")
                return { status: 409, body: { error: "world_unobservable" } };
            }
            const latest = await find(id);
            if (!latest || latest.status !== "completed" || owned.has(id))
              return { status: 409, body: { error: "job_busy" } };
            if (latest.blends[mode] === "available") return { body: latest };
            owned.add(id);
            latest.blends[mode] = "queued";
            delete latest.blendError;
            queueAgentFeed(latest);
            await save(latest).catch((error) => {
              owned.delete(id);
              agentFeeds.delete(id);
              throw error;
            });
            queue.push({ job: latest, exportOnly: true });
            void work();
            return { status: 202, body: latest };
          }
          if (request.method !== "GET" && request.method !== "HEAD") {
            return { status: 405, body: { error: "method_not_allowed" } };
          }
          if (!artifact) return { body: job };
          if (
            artifact === "agent-events" &&
            request.method === "GET" &&
            job.agent
          ) {
            return {
              headers: {
                "content-type": "text/event-stream; charset=utf-8",
                "cache-control": "private, no-store",
                "x-accel-buffering": "no",
              },
              stream: streamAgent(id, agentFeeds.get(id) ?? job.agent),
            };
          }
          if (artifact === "video" && job.container !== "png")
            return sendFile(
              path.join(dir, "input." + job.container),
              media[job.container],
              request,
            );
          if (artifact === "frame" && job.container === "png") {
            const index = Number(request.query.index ?? 0);
            if (
              !Number.isInteger(index) ||
              index < 0 ||
              index >= job.frameCount!
            )
              return { status: 404, body: { error: "artifact_missing" } };
            return sendFile(
              path.join(dir, "images", frameName(index)),
              "image/png",
              request,
            );
          }
          if (!job.summary) return { status: 409, body: { error: "job_busy" } };
          if (artifact === "trajectory") {
            return sendFile(
              path.join(dir, "trajectory.json"),
              "application/json",
              request,
              request.query.download === "1" ? "trajectory.json" : undefined,
            );
          }
          if (artifact === "script") {
            return sendFile(
              path.join(tools, "blender_export.py"),
              "text/plain; charset=utf-8",
              request,
              "build_camera_in_blender.py",
            );
          }
          if (artifact === "blend") {
            const mode = readBlendMode(request.query.mode);
            if (mode && job.blends[mode] === "available")
              return sendFile(
                path.join(dir, blendFile(mode)),
                "application/octet-stream",
                request,
                `camera-${mode}.blend`,
              );
          }
          return { status: 404, body: { error: "artifact_missing" } };
        }

        return { api: { main: { handle } } };
      },
    },
  },
} satisfies WorkbenchPackage;
