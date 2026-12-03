// Basic core contract for the Apps CI job, which installs only root packages.
// PENGUIN_CORE can point the same tests at the real 0.2.20 core.
import * as fs from "node:fs/promises";
import path from "node:path";
import { parse } from "yaml";

export const agentDir = (root, projectId, agentId) =>
  path.join(root, "projects", projectId, "agents", agentId);

export const workspacesDir = (root, projectId, agentId) =>
  path.join(agentDir(root, projectId, agentId), "workspaces");

export async function loadAgentState({ root, projectId, agentId }) {
  const stateDir = path.join(agentDir(root, projectId, agentId), "agent_state");
  const systemConfig = parse(
    await fs.readFile(path.join(stateDir, "system_config.yaml"), "utf8"),
  );
  if (typeof systemConfig?.system_prompt !== "string")
    throw new Error("missing system_prompt");
  return { stateDir, systemConfig };
}

export function buildToolConfig({ systemConfig }) {
  const builtin = systemConfig.tools?.builtin ?? [{ name: "exec_command" }];
  return {
    customTools: builtin.map((tool) => ({ ...tool })),
    mcpServers: systemConfig.tools?.mcpServers ?? [],
  };
}

export async function listInstalledHooks(root, projectId, agentId) {
  const hooks = path.join(
    agentDir(root, projectId, agentId),
    "agent_state",
    "hooks",
  );
  return Promise.all(
    (
      await fs.readdir(hooks).catch((err) => {
        if (err.code === "ENOENT") return [];
        throw err;
      })
    )
      .filter((name) => !name.startsWith("."))
      .sort((a, b) => a.localeCompare(b))
      .map(async (name) => {
        const dir = path.join(hooks, name);
        const manifest = JSON.parse(
          await fs.readFile(path.join(dir, "hooks.json"), "utf8"),
        );
        return {
          pre_tool_use: [],
          user_prompt: [],
          stop: [],
          ...manifest,
          dir,
          name,
        };
      }),
  );
}
