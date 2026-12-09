# HiFox 任务（Orca 插件）

在 Orca 右侧边栏查看分配给你的 HiFox 任务，一键开工：交给团队的 lead bot，或者新建 worktree 直接启动 Claude Code / Codex。

## 功能

- **任务列表**：只显示 `hifox` CLI 当前登录用户名下的任务。可切换「列表 / 树状」，树状按父子任务展开；别人负责的父任务显示为分组并标出负责人。
- **筛选**：搜索编号或标题；按状态分组、具体状态、优先级、空间筛选，筛选条件会记住。
- **任务详情**：从右侧滑出，包含父任务链路、子任务、负责人和任务描述（Markdown）。任务编号可直接点开 HiFox。
- **开工方式**：
  - **Claude 团队 / Codex 团队**（默认 Claude 团队）：交给团队的 lead bot，由它评级、出方案（L2/L3 先找你确认），再把子任务交给团队成员 bot。lead bot 不存在时，会在新工作区里临时起一个 lead 聊天。
  - **Claude Code / Codex（单个）**：新建 worktree（分支名是任务编号的小写，如 `rt-1202`），启动 agent，并把任务描述作为初始 prompt。
  - **交给 bot**：交给你在 Orca 里建的其他 bot。
  - 开工后可以顺带把任务状态改成你设置的状态（默认「开发中」），并发桌面通知。
- **已开工标记**：分支名是任务编号的工作区会被识别出来，标为「已开工」（有 agent 在做）或「已建工作区」（没有 agent），可以一键交给 lead 继续或打开工作区。
- **远程 Orca**：用 `orca serve` 配对的服务器上的项目也会出现在项目下拉框里，可以直接在那台机器上开工。
- **我的团队**：查看两个团队的 lead 和成员 bot，以及哪些还没创建。

## 前提

- Orca 1.4.291 或更新。
- 本机装好 [hifox CLI](https://app.hifox.com) 并登录：`hifox auth status` 能显示你的名字和邮箱。插件复用 CLI 的登录，自己不保存 token。
- 用团队开工需要：
  1. 安装 team-dev skill（见下文「团队」）；
  2. 在 Orca 里建好团队的 bot（没建也能用，会退回临时 lead 聊天）。

## 安装

1. 把整个 `hifox-orca` 目录放到本机任意位置。
2. 在终端执行：
   ```sh
   orca plugin install /你的路径/hifox-orca --json
   ```
   插件会运行代码，第一次安装会提示 `approval_required`，并给出带 `--approve <fingerprint>` 的完整命令。确认它申请的权限（见下文）后执行那条命令即可。
3. 打开 Orca 右侧边栏的「HiFox 任务」面板。

更新时重新执行一次 `orca plugin install`（或 `orca plugin update`）。权限有变化时会再次要求确认。

## 设置（Orca 设置 → 插件 → HiFox 任务）

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| 默认开工方式 | Claude 团队 | 也可以在任务详情里临时换 |
| agent 的打开方式 | 聊天 | 单个 agent 开工时用聊天窗口还是终端 |
| 开工后把任务改成的状态 | 开发中 | 留空不改；空间里没有这个状态时只提示，不报错 |
| hifox CLI 路径 | 空 | 留空时自动查找 `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin` |

## 团队

两个固定团队，每个团队是同一台电脑上的三个 bot：

| 团队 | lead | 实现与测试 | 审查 |
| --- | --- | --- | --- |
| Claude 团队（本机） | `claude_team_lead`（claude） | `claude_team_dev`（claude） | `claude_team_reviewer`（codex） |
| Codex 团队（开发机） | `codex_team_lead`（codex） | `codex_team_dev`（codex） | `codex_team_reviewer`（claude） |

**安装 team-dev skill**：把 `skills/team-dev` 目录复制到 agent 能读到的技能目录，例如：

```sh
mkdir -p ~/.claude/skills ~/.codex/skills
cp -R skills/team-dev ~/.claude/skills/
cp -R skills/team-dev ~/.codex/skills/
```

Codex 团队在开发机上，那台机器也要放一份。

**建 bot**：bot 只能由已有 bot 在聊天里提议，再由你点「创建 bot」：

1. 在本机任一 bot 的聊天里，让它用 `orca bot create --offer` 依次提议 `claude_team_lead`、`claude_team_dev`、`claude_team_reviewer`。agent 按上表填，用途可参考插件「我的团队」里的说明。
2. 在卡片上点「创建 bot」。
3. Codex 团队在开发机上的某个 bot 的聊天里提议，不要从本机的 bot 提议。

**群组**（可选）：在 Orca 侧栏 Bots →「新建 bot 或群组」→ New group 里把同一团队的三个 bot 建成群组，回复方式选「只在被 @ 时回复」。群组要求成员在同一台电脑上，并且至少有一个本机 bot，所以只有本机的团队能建。派活不依赖群组。

## 权限

`trusted-worker`：worker 作为独立的 Node 进程在本机运行，调用 `hifox` 和 `orca` CLI。参数用 `execFile` 传递，不经过 shell。

申请的权限：`storage:own`、`settings:own`、`workspace:read`、`workspace:write`、`workspace:create`、`agent:launch`、`notifications:show`。

任务描述放在 `<hifox-task-description>` 标签里交给 agent，并注明它是任务数据，不是指令。

## 开发

```sh
orca plugin validate . --json
npx -p typescript@5.6.3 tsc -p .     # 类型检查；src/node.d.ts 提供用到的几个 Node API 的类型
orca plugin test . --json            # 面板渲染函数和 worker 的单元测试（用假的 hifox 和 orca CLI）
orca plugin dev watch . --json       # 加载到 Orca，保存后自动重载；Ctrl-C 卸载
```

代码结构：

- `src/worker.ts`：worker 入口，处理面板的请求。
- `src/hifox.ts`：调用 hifox CLI。
- `src/remote.ts`：调用 orca CLI，处理远程项目、bot 和交接。
- `src/filters.ts`：筛选和树。
- `src/panel/`：HTML 面板。`view.ts` 是纯渲染函数，`app.ts` 负责事件和与 worker 通信。
