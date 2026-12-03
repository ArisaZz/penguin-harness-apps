import { Component } from "@prismshadow/penguin-core/plugin";
import type { Plugin } from "@prismshadow/penguin-core/plugin";

/**
 * Everything this plugin carries, declared for the PenguinHarness plugin library. Data only:
 * the class has no body and the package no entry point; `npm run build` writes this literal
 * into ifaces.json.
 */
@Component({
  contributes: {
    "PluginLibraryModule.cards": [
      {
        id: "agent-teams-board.card",
        title: "Agent Teams Board",
        titleZh: "任务树与依赖看板",
        descriptionZh:
          "对现有本地仓库发起四路并行只读评审，查看评审会话活动和任务依赖 DAG。四份报告全部交付后，自动启动汇总会话。关闭重开可恢复报告与任务状态。",
        shortDescription:
          "Follow parallel reviews and their summary dependency graph.",
        shortDescriptionZh: "查看四路并行评审与汇总任务依赖。",
        category: "software-development",
        icon: "icon.svg",
        preinstall: false,
        quickStart: {
          prompt:
            "Open the Agent Teams Board from the App Center and start a review run.",
          promptZh: "从应用中心打开任务树与依赖看板，发起一次评审运行。",
        },
      },
    ],
    "PluginLibraryModule.workbenches": [
      {
        id: "agent-teams-board.workbench.agent-teams-board",
        name: "agent-teams-board",
        path: "workbenches/agent-teams-board",
      },
    ],
  },
})
export class AgentTeamsBoardPlugin {}

export default { modules: [AgentTeamsBoardPlugin] } satisfies Plugin;
