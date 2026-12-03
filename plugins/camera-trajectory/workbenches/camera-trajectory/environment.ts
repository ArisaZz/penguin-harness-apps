import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
const run = promisify(execFile);

export function windowsBlenderCandidates(env: NodeJS.ProcessEnv) {
  const roots = new Set(
    [
      env.ProgramW6432,
      env.ProgramFiles,
      env["ProgramFiles(x86)"],
      "C:\\Program Files",
    ].filter((root): root is string => !!root && path.win32.isAbsolute(root)),
  );
  return ["5.3", "4.5", "4.2"].flatMap((version) =>
    [...roots].map((root) =>
      path.win32.join(
        root,
        "Blender Foundation",
        "Blender " + version,
        "blender.exe",
      ),
    ),
  );
}

function blenderExecutable(env: NodeJS.ProcessEnv) {
  if (env.PENGUIN_CAMERA_BLENDER) return env.PENGUIN_CAMERA_BLENDER;
  const candidates =
    process.platform === "win32"
      ? windowsBlenderCandidates(env)
      : (env.PATH ?? "")
          .split(path.delimiter)
          .filter((entry) => path.isAbsolute(entry))
          .map((entry) => path.join(entry, "blender-5.3"));
  if (env.PENGUIN_HOME)
    candidates.unshift(
      path.join(
        env.PENGUIN_HOME,
        "bin",
        process.platform === "win32" ? "blender.exe" : "blender",
      ),
    );
  for (const candidate of candidates) {
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Continue to the next installed version.
    }
  }
  return "blender";
}

export function cameraEnvironment(env: NodeJS.ProcessEnv) {
  const blender = () => blenderExecutable(env);
  function python() {
    if (env.PENGUIN_CAMERA_PYTHON) return env.PENGUIN_CAMERA_PYTHON;
    if (env.PENGUIN_HOME) {
      const venv = path.join(
        env.PENGUIN_HOME,
        "camera-venv",
        process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
      );
      try {
        accessSync(venv, constants.X_OK);
        return venv;
      } catch {
        // A server can also provide its camera dependencies on PATH.
      }
    }
    return process.platform === "win32" ? "python" : "python3";
  }

  async function checkBlender() {
    const executable = blender();
    try {
      const { stdout } = await run(executable, ["--version"], {
        env,
        timeout: 10_000,
        encoding: "utf8",
      });
      const version = stdout.match(/^Blender (.+)$/m)?.[1];
      return { executable, version };
    } catch {
      return { executable };
    }
  }

  return { blender, checkBlender, python };
}
