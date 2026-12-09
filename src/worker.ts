// The plugin's worker: a Node process Orca starts on the panel's first request. It runs the
// local `hifox` CLI and creates Orca workspaces; the panel only draws what it answers.
import type { OrcaWorkerApi } from 'orca/worker'
import {
  agentPrompt,
  cliRunner,
  listPeople,
  listTasks,
  resolveHifox,
  setStatus,
  viewTask,
  whoami,
  workspaceName,
  type People,
  type StartMode,
  type RunCli
} from './hifox'
import type { StartedAt, TaskLink } from './protocol'
import {
  activateRemoteWorkspace,
  allRemoteProjects,
  handToBot,
  listBots,
  createRemoteWorkspace,
  launchRemoteAgent,
  listEnvironments,
  listRemoteWorktrees,
  renameRemoteWorkspace,
  resolveOrca,
  worktreesWithAgents,
  type Surface
} from './remote'

const LINKS = 'links'

type Links = Record<string, TaskLink>

/** `refs/heads/rt-1202` or `rt-1202` -> `RT-1202`; null for any other branch. */
export function identifierOfBranch(branch: string | null | undefined): string | null {
  const name = (branch ?? '').replace(/^refs\/heads\//, '')
  return /^[a-z][a-z0-9]*-\d+$/i.test(name) ? name.toUpperCase() : null
}

const AGENT_LABEL: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  'team-claude': 'Claude 团队（lead：Claude Code）',
  'team-codex': 'Codex 团队（lead：Codex）'
}
const AGENTS = new Set(['claude', 'codex', 'team-claude', 'team-codex', 'none'])

/** A team choice runs its lead's agent with the team prompt. */
function leadOf(choice: string): { agent: string; mode: StartMode } {
  if (choice === 'team-claude') return { agent: 'claude', mode: 'team-claude' }
  if (choice === 'team-codex') return { agent: 'codex', mode: 'team-codex' }
  return { agent: choice, mode: 'solo' }
}
const SURFACE_LABEL: Record<Surface, string> = { chat: '聊天', terminal: '终端' }

/** The agent for one start: the panel's choice when it is a known one, else the setting. */
function pickAgent(requested: string | undefined, setting: string): string {
  return requested && AGENTS.has(requested) ? requested : AGENTS.has(setting) ? setting : 'claude'
}

/**
 * The CLI selector for a workspace id: a plugin id (`identity:wt2:…`) is already a selector;
 * a CLI worktree id (`repoId::path`) takes `id:`.
 */
export function selectorOf(workspaceId: string): string {
  return workspaceId.startsWith('identity:') ? workspaceId : `id:${workspaceId}`
}

/** `…::/path` -> `/path`; worktree ids from the CLI end in the checkout path. */
function pathOf(worktreeId: string): string {
  const at = worktreeId.indexOf('::')
  return at === -1 ? worktreeId : worktreeId.slice(at + 2).split('::')[0]
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function setting(orca: OrcaWorkerApi, key: string, fallback: string): Promise<string> {
  const value = await orca.settings.get(key)
  return typeof value === 'string' ? value : fallback
}

async function readLinks(orca: OrcaWorkerApi): Promise<Links> {
  const value = await orca.storage.get(LINKS)
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Links) : {}
}

/** Tests pass their own CLI runners; Orca calls `activate(orca)` with the real ones. */
export function activateWith(
  orca: OrcaWorkerApi,
  makeRunner: (binary: string) => RunCli,
  orcaCli: RunCli = makeRunner(resolveOrca())
): void {
  const runner = async (): Promise<RunCli> => makeRunner(resolveHifox(await setting(orca, 'hifoxPath', '')))
  let assignee: string | null = null
  let people: Promise<People> | null = null
  /** The directory changes rarely; one lookup per worker life is enough for the detail view. */
  const directory = async (): Promise<People> => (people ??= listPeople(await runner()))

  async function me(run: RunCli): Promise<string> {
    if (!assignee) {
      const who = await whoami(run)
      if (!who.email) throw new Error('hifox auth status 没有返回邮箱')
      assignee = `member:${who.email}`
    }
    return assignee
  }

  orca.panels.handle('hifox.whoami', async () => {
    try {
      const who = await whoami(await runner())
      return { ok: true, ...who }
    } catch (error) {
      return { ok: false, error: message(error) }
    }
  })

  orca.panels.handle('hifox.tasks', async (_input, { signal }) => {
    try {
      const run = await runner()
      return { tasks: await listTasks(run, await me(run), signal) }
    } catch (error) {
      return { tasks: [], error: message(error) }
    }
  })

  orca.panels.handle('hifox.task', async ({ identifier }) => {
    try {
      return { task: await viewTask(await runner(), identifier, await directory()) }
    } catch (error) {
      return { error: message(error) }
    }
  })

  orca.panels.handle('orca.projects', async () => {
    const [local, remote] = await Promise.all([orca.host.call('project.list'), allRemoteProjects(orcaCli)])
    const projects = local.projects
      .filter((project) => project.kind === 'git' && !project.hidden)
      .map((project) => ({ id: project.id, name: project.name, hostId: project.hostId }))
    return {
      projects: [...projects, ...remote.projects],
      ...(remote.errors.length ? { errors: remote.errors } : {})
    }
  })

  orca.panels.handle('hifox.startedMap', async () => {
    const started: Record<string, StartedAt[]> = {}
    const add = (branch: string | null, at: StartedAt) => {
      const id = identifierOfBranch(branch)
      if (id) (started[id] ??= []).push(at)
    }
    const projects = new Map(
      (await orca.host.call('project.list')).projects.map((p) => [p.id, p.name] as const)
    )
    const localAgents = await worktreesWithAgents(orcaCli).catch(() => new Set<string>())
    const localAgentPaths = new Set([...localAgents].map(pathOf))
    for (const w of (await orca.host.call('workspace.list')).workspaces) {
      if (w.kind !== 'worktree' || w.hostId === null || w.hostId.startsWith('runtime:')) continue
      add(w.branch, {
        workspaceId: w.id,
        label: `本机 / ${w.project ?? projects.get(w.projectId ?? '') ?? w.name}`,
        hasAgent: localAgentPaths.has(w.path)
      })
    }
    // Remote servers: one bounded CLI call each; an unreachable one is skipped.
    const environments = await listEnvironments(orcaCli).catch(() => [] as string[])
    await Promise.all(
      environments.map(async (environment) => {
        try {
          const [worktrees, remoteProjects, agents] = await Promise.all([
            listRemoteWorktrees(orcaCli, environment),
            allRemoteProjects(orcaCli),
            worktreesWithAgents(orcaCli, environment).catch(() => new Set<string>())
          ])
          const names = new Map(remoteProjects.projects.filter((p) => p.environment === environment).map((p) => [p.id, p.name]))
          for (const w of worktrees) {
            add(w.branch, {
              workspaceId: w.id,
              environment,
              label: `${environment} / ${names.get(w.repoId) ?? w.repoId}`,
              hasAgent: agents.has(w.id)
            })
          }
        } catch (error) {
          orca.log(`startedMap ${environment}: ${message(error)}`)
        }
      })
    )
    return { started }
  })

  orca.panels.handle('orca.openWorkspace', async ({ workspaceId, environment }) => {
    try {
      if (environment) await activateRemoteWorkspace(orcaCli, environment, workspaceId)
      else await orca.host.call('workspace.open', { workspaceId })
      return {}
    } catch (error) {
      return { error: message(error) }
    }
  })

  orca.panels.handle('hifox.start', async ({ identifier, projectId, hostId, environment, agent: requested }) => {
    let task
    try {
      task = await viewTask(await runner(), identifier)
    } catch (error) {
      return { error: `读取任务失败：${message(error)}` }
    }

    const choice = pickAgent(requested, await setting(orca, 'agent', 'team-claude'))
    const { agent, mode } = leadOf(choice)
    const surface = await surfaceSetting()
    const prompt = agentPrompt(task, mode)
    const launch = agent !== 'none' ? { agent, prompt, surface } : {}
    // The plugin host API always opens a terminal; a local chat start goes through the CLI after.
    const launchLater = agent !== 'none' && !environment && surface === 'chat'
    const where = await describeProject(projectId, environment)
    const name = workspaceName(task.identifier)
    const displayName = `${task.identifier} ${task.title}`.slice(0, 80)
    let workspaceId: string
    try {
      if (environment) {
        workspaceId = await createRemoteWorkspace(orcaCli, { environment, repoId: projectId, name, ...launch })
      } else {
        const created = await orca.host.call('workspace.create', {
          projectId,
          ...(hostId ? { hostId } : {}),
          name,
          ...(agent !== 'none' && !launchLater ? { agent, prompt } : {}),
          open: true
        })
        workspaceId = created.workspaceId
      }
    } catch (error) {
      const text = message(error)
      const hint = /already exists|已存在/i.test(text) ? `（分支 ${name} 已存在，这个任务可能已经开过工）` : ''
      return { error: `在 ${where} 创建工作区失败${hint}：${text}` }
    }

    // The sidebar shows the task, not just the branch name.
    const rename = environment
      ? renameRemoteWorkspace(orcaCli, environment, workspaceId, displayName)
      : orca.host.call('workspace.rename', { workspaceId, name: displayName })
    await rename.catch((error) => orca.log(`rename failed: ${message(error)}`))

    const link: TaskLink = {
      workspaceId,
      identifier: task.identifier,
      title: task.title,
      url: task.url,
      ...(environment ? { environment } : {})
    }
    // Remote workspaces never reach this worker's workspace events, so only local ones are linked.
    if (!environment) await orca.storage.set(LINKS, { ...(await readLinks(orca)), [workspaceId]: link })
    orca.panels.post('hifox.started', { link })

    let launchWarning: string | undefined
    if (launchLater) {
      try {
        await launchRemoteAgent(orcaCli, { worktree: selectorOf(workspaceId), agent, prompt, surface })
      } catch (error) {
        launchWarning = `工作区已创建，但启动 agent 失败：${message(error)}`
      }
    }
    const launched = agent !== 'none' && !launchWarning
    const base = {
      workspaceId,
      where,
      branch: name,
      agent: launched ? `${AGENT_LABEL[choice] ?? choice}（${SURFACE_LABEL[surface]}）` : null
    }
    const moved = launchWarning ? {} : await moveStatus(task)
    const answer: typeof base & { statusChanged?: string; warning?: string } = {
      ...base,
      ...moved,
      ...(launchWarning ? { warning: launchWarning } : {})
    }
    // A desktop notice, so the result is seen even when the panel is scrolled or hidden.
    void orca.host
      .call('notifications.show', {
        title: `${task.identifier} 已开工`,
        body: [`${where}，分支 ${name}`, answer.agent ? `已启动 ${answer.agent}` : '未启动 agent'].join('；')
      })
      .catch((error) => orca.log(`notify failed: ${message(error)}`))
    return answer
  })

  orca.panels.handle('orca.bots', async () => {
    try {
      return { bots: await listBots(orcaCli) }
    } catch (error) {
      return { bots: [], error: message(error) }
    }
  })

  orca.panels.handle('hifox.handToBot', async ({ identifier, bot, server, project, workspace }) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(bot)) return { error: `不是有效的 bot 名字：${bot}` }
    if (server !== undefined && !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(server)) return { error: `不是有效的服务器名：${server}` }
    let task
    try {
      task = await viewTask(await runner(), identifier)
    } catch (error) {
      return { error: `读取任务失败：${message(error)}` }
    }
    let renameWarning: string | undefined
    let viaHome: boolean | undefined
    try {
      ;({ renameWarning, viaHome } = await handToBot(orcaCli, {
        bot,
        ...(server ? { server } : {}),
        findKey: task.identifier,
        subject: `${task.identifier} ${task.title}`.slice(0, 120),
        body: [
          '主人把这个 HiFox 任务交给你。请按你的 SOUL 和 team-dev skill 处理：评级、出方案（L2/L3 先给主人确认）、拆分派工给本团队成员 bot、集成、验收。',
          placeLine(project, workspace),
          '',
          agentPrompt(task)
        ].join('\n')
      }))
    } catch (error) {
      return { error: `交给 ${bot} 失败：${message(error)}` }
    }
    if (renameWarning) orca.log(`hand-off chat title: ${renameWarning}`)
    void orca.host
      .call('notifications.show', {
        title: `${task.identifier} 已交给 ${bot}`,
        body: viaHome ? '已发到这个 bot 的主聊天，它会为任务新开一个聊天' : '在这个 bot 的新聊天里查看进度'
      })
      .catch((error) => orca.log(`notify failed: ${message(error)}`))
    const moved = await moveStatus(task)
    const warning = [moved.warning, renameWarning].filter(Boolean).join('；')
    return { ...moved, ...(warning ? { warning } : {}), ...(viaHome ? { viaHome } : {}) }
  })

  /** The place the person picked, as one line for the lead bot; it still applies the paired-dev-machine rule. */
  function placeLine(
    project?: { id: string; name: string; environment?: string },
    workspace?: { workspaceId: string; label: string; environment?: string }
  ): string {
    if (workspace) {
      return `主人指定在已有工作区继续：${workspace.label}（工作区 id:${workspace.workspaceId}${workspace.environment ? `，在 ${workspace.environment}` : '，在本机'}）。`
    }
    if (project) {
      return `主人选的项目：${project.environment ?? '本机'} / ${project.name}（repoId ${project.id}）。开发和测试仍按 team-dev 的「用哪台电脑」规则安排。`
    }
    return '主人没指定项目：自己选项目和机器，不确定就问主人。'
  }

  async function surfaceSetting(): Promise<Surface> {
    return (await setting(orca, 'surface', 'chat')) === 'terminal' ? 'terminal' : 'chat'
  }

  /** Moves the task to the start status setting, when it is set and differs. */
  async function moveStatus(task: { identifier: string; statusName: string }): Promise<{ statusChanged?: string; warning?: string }> {
    const startStatus = (await setting(orca, 'startStatus', '开发中')).trim()
    if (!startStatus || startStatus === task.statusName) return {}
    try {
      await setStatus(await runner(), task.identifier, startStatus)
      return { statusChanged: startStatus }
    } catch (error) {
      return { warning: `任务状态未改成「${startStatus}」：${message(error)}` }
    }
  }

  orca.panels.handle('hifox.startAgent', async ({ identifier, workspaceId, environment, agent: choice }) => {
    if (!AGENTS.has(choice) || choice === 'none') return { error: `不支持的 agent：${choice}` }
    const { agent, mode } = leadOf(choice)
    let task
    try {
      task = await viewTask(await runner(), identifier)
    } catch (error) {
      return { error: `读取任务失败：${message(error)}` }
    }
    const surface = await surfaceSetting()
    try {
      const prompt = agentPrompt(task, mode)
      if (environment || surface === 'chat') {
        await launchRemoteAgent(orcaCli, { environment, worktree: selectorOf(workspaceId), agent, prompt, surface })
      } else {
        await orca.host.call('agent.launch', { workspaceId, agent, prompt })
      }
    } catch (error) {
      return { error: `启动 agent 失败：${message(error)}` }
    }
    const label = `${AGENT_LABEL[choice] ?? choice}（${SURFACE_LABEL[surface]}）`
    void orca.host
      .call('notifications.show', { title: `${task.identifier} 已开工`, body: `已在现有工作区启动 ${label}` })
      .catch((error) => orca.log(`notify failed: ${message(error)}`))
    return { agent: label, ...(await moveStatus(task)) }
  })

  async function describeProject(projectId: string, environment?: string): Promise<string> {
    try {
      if (environment) {
        const { projects } = await allRemoteProjects(orcaCli)
        const name = projects.find((p) => p.environment === environment && p.id === projectId)?.name
        return `${environment} / ${name ?? projectId}`
      }
      const { projects } = await orca.host.call('project.list')
      return `本机 / ${projects.find((p) => p.id === projectId)?.name ?? projectId}`
    } catch {
      return environment ? `${environment} / ${projectId}` : `本机 / ${projectId}`
    }
  }

  orca.panels.handle('hifox.currentLink', async () => {
    const context = await orca.host.call('workspace.readContext')
    const id = context?.workspaceId
    return { link: id ? ((await readLinks(orca))[id] ?? null) : null }
  })

  // Forget links to workspaces that were removed.
  orca.events.on('workspace.removed', async ({ workspaceId, workspaceListId }) => {
    const links = await readLinks(orca)
    const stale = [workspaceId, workspaceListId].filter((id): id is string => !!id && id in links)
    if (stale.length === 0) return
    for (const id of stale) delete links[id]
    await orca.storage.set(LINKS, links)
  })
}

export default function activate(orca: OrcaWorkerApi): void {
  activateWith(orca, cliRunner)
}
