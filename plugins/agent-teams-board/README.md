# Agent Teams Board

Run four parallel reviews of a local repository in PenguinHarness. The reviewers cover features and workflows, bugs, security, and performance. The board shows their session activity and the task dependency graph. A fifth session cross-checks the four reports after all four reviews succeed and return a deliverable.

## Setup

1. Use PenguinHarness 0.2.20 or newer with a default model configured for the project. Install the plugin and open **Agent Teams Board** in the App Center.
2. Create a dedicated agent in the same project, separate from the agent that owns the board. Enable hooks, use the built-in `read_file` as its only tool, and configure it without MCP servers or other active hook commands. The board leaves existing agent settings and hooks alone.
3. Put an existing checkout under `<penguin data root>/projects/<project>/agents/<reviewer>/workspaces/<repository>`. Enter the repository URL and the reviewer's agent ID in the board. The last URL path segment, without a trailing `.git`, supplies the checkout folder name. The URL labels the review and the configured model receives the review input.

## Sessions and permissions

The workbench coordinates four separate, top-level PenguinHarness reviewer sessions. The fifth session uses the same dedicated agent to summarize the reports without tool access. The native session list displays each session separately and there is no captain or native parent-child linkage.

Every session uses `deny-all` approval. The board installs a scoped `pre_tool_use` hook on the dedicated reviewer and explicitly approves only `read_file` for a registered reviewer session and a verified, absolute path from the checkout's source inventory. The board inventories up to 96 small source and documentation files, skipping hidden files and directories, links, common build and dependency directories, and names that commonly contain credentials. Reviewers receive the inventory as paths and read the relevant files with `read_file`. Without a read grant or a successful hook verdict, approval remains `deny-all`. The board checks the effective tool and hook configuration before submitting turns. Keep the dedicated reviewer's configuration and hooks fixed while a review runs.

The board stores session IDs before submission. Its live feed captures task and tool activity while connected. After a reload it reads saved session results from PenguinHarness and recovers final reports, statuses, and the dependency gate. Activity missed while the workbench was unavailable is absent from its feed. A persisted dispatch claim prevents duplicate turns across reloads. When a dispatch was interrupted before the host can confirm its result, the board reports the failure after a grace period so the user can start a new run.

## License

Apache-2.0
