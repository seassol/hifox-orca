// Pure HTML renderers for the panel (src/panel/app.ts paints them). No DOM here, so
// `orca plugin test` can check them in Node. Every task field is escaped before it reaches HTML.
import {
  ancestorsOf,
  applyFilters,
  buildTree,
  childrenOf,
  DEFAULT_FILTERS,
  GROUPS,
  normalize,
  PRIORITIES,
  PRIORITY_LABEL,
  spaceOptions,
  statusOptions,
  type Filters,
  type TaskNode
} from '../filters'
import type { GitProject, HifoxTask, HifoxTaskDetail, StartedAt, TaskLink } from '../protocol'

export type StartResult =
  | { kind: 'running'; identifier: string; where: string }
  | {
      kind: 'done'
      identifier: string
      tone: 'success' | 'warning' | 'danger'
      title: string
      lines: string[]
      open?: { workspaceId: string; environment?: string }
    }

export type UiState = {
  tasks: HifoxTask[] | null
  loadError: string | null
  loading: boolean
  who: string | null
  filters: Filters
  view: 'list' | 'tree'
  /** Tree branches the person closed; everything else on a match's path stays open. */
  collapsed: string[]
  filtersOpen: boolean
  projects: GitProject[]
  projectErrors: string[]
  projectKey: string
  /** The agent for the next start; '' until the person picks one, which means the setting. */
  agentChoice: string
  agentSetting: string
  /** Workspaces whose branch is a task identifier: the list marks those tasks. */
  started: Record<string, StartedAt[]>
  current: TaskLink | null
  /** The task whose drawer is open. */
  selected: string | null
  detail: HifoxTaskDetail | null
  detailError: string | null
  startResult: StartResult | null
  /** Bots this Orca reaches; a lead bot can take a task over. */
  bots: Bot[]
  botsError: string | null
  /** The 「我的团队」 view replaces the list while open. */
  teamsOpen: boolean
}

export type Bot = { name: string; agent: string; specialty: string; server?: string }

export function initialState(): UiState {
  return {
    tasks: null,
    loadError: null,
    loading: false,
    who: null,
    filters: DEFAULT_FILTERS,
    view: 'list',
    collapsed: [],
    filtersOpen: false,
    projects: [],
    projectErrors: [],
    projectKey: '',
    agentChoice: '',
    agentSetting: 'team-claude',
    started: {},
    current: null,
    selected: null,
    detail: null,
    detailError: null,
    startResult: null,
    bots: [],
    botsError: null,
    teamsOpen: false
  }
}

/** The two fixed teams. A team start hands the task to the team's lead bot; without the bot it
 *  falls back to a temporary lead chat in a new workspace. */
export const TEAMS = [
  {
    value: 'team-claude',
    name: 'Claude 团队',
    leadBot: 'claude_team_lead',
    lead: 'Claude Code',
    machine: '本机',
    members: [
      { role: '实现与测试', agent: 'claude', bot: 'claude_team_dev', note: '只做 lead 派来的子任务' },
      { role: '审查', agent: 'codex', bot: 'claude_team_reviewer', note: '只读审查，换一家模型' }
    ]
  },
  {
    value: 'team-codex',
    name: 'Codex 团队',
    leadBot: 'codex_team_lead',
    lead: 'Codex',
    machine: '配对的开发机',
    members: [
      { role: '实现与测试', agent: 'codex', bot: 'codex_team_dev', note: '只做 lead 派来的子任务' },
      { role: '审查', agent: 'claude', bot: 'codex_team_reviewer', note: '只读审查，换一家模型' }
    ]
  }
] as const

export const AGENT_OPTIONS = [
  { value: 'team-claude', label: 'Claude 团队（交给 claude_team_lead）' },
  { value: 'team-codex', label: 'Codex 团队（交给 codex_team_lead）' },
  { value: 'claude', label: 'Claude Code（单个）' },
  { value: 'codex', label: 'Codex（单个）' },
  { value: 'none', label: '不启动（只建工作区）' }
]

/** Picker values that hand the task to a bot: `bot:<server or local>:<name>`. */
export function botValue(bot: Bot): string {
  return `bot:${bot.server ?? 'local'}:${bot.name}`
}

export function parseBotValue(value: string): { name: string; server?: string } | null {
  const m = /^bot:([^:]+):(.+)$/.exec(value)
  if (!m) return null
  return { name: m[2], ...(m[1] === 'local' ? {} : { server: m[1] }) }
}

function botLabel(bot: Bot): string {
  return `交给 bot：${bot.name}（${bot.server ?? '本机'}）`
}

/** Team leads and members are reached through their team, so only other bots get their own option. */
function teamBot(name: string): boolean {
  return TEAMS.some((t) => t.leadBot === name || t.members.some((m) => m.bot === name))
}

export function startOptions(state: UiState): { value: string; label: string }[] {
  const others = state.bots.filter((bot) => !teamBot(bot.name))
  return [...AGENT_OPTIONS, ...others.map((bot) => ({ value: botValue(bot), label: botLabel(bot) }))]
}

/** The lead bot a choice reaches: a team's lead when it exists, or a bot picked directly. */
export function leadBotFor(state: UiState, choice: string): { name: string; server?: string } | null {
  const direct = parseBotValue(choice)
  if (direct) return direct
  const team = TEAMS.find((t) => t.value === choice)
  if (!team) return null
  const bot = state.bots.find((b) => b.name === team.leadBot)
  return bot ? { name: bot.name, ...(bot.server ? { server: bot.server } : {}) } : null
}

export function teamOf(choice: string) {
  return TEAMS.find((t) => t.value === choice) ?? null
}

const ICONS = {
  refresh:
    '<path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  play: '<path d="M7 4v16l13-8z"/>',
  filter: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>'
} as const

export function icon(name: keyof typeof ICONS): string {
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`
}

export function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** Local and remote project ids can collide, so the picker keys on both. */
export function projectKey(project: GitProject): string {
  return `${project.environment ?? 'local'}::${project.id}`
}

export function projectLabel(project: GitProject): string {
  return project.environment ? `${project.environment} / ${project.name}` : `本机 / ${project.name}`
}

export function chosenAgent(state: UiState): string {
  const valid = (v: string) => startOptions(state).some((o) => o.value === v)
  if (valid(state.agentChoice)) return state.agentChoice
  // A remembered bot that this Orca cannot reach right now falls back to the setting.
  return valid(state.agentSetting) ? state.agentSetting : 'team-claude'
}

export function assigneeText(task: HifoxTask): string {
  return task.assignees.length ? task.assignees.join('、') : '未分配'
}

/** 已开工 when an agent runs in one of the task's workspaces, else 已建工作区. */
export function startedTag(places: readonly StartedAt[] | undefined): string {
  if (!places?.length) return ''
  return places.some((place) => place.hasAgent) ? '已开工' : '已建工作区'
}

const CATEGORIES = ['started', 'unstarted', 'backlog', 'completed', 'canceled']

function statusPill(task: HifoxTask, context = false): string {
  const category = CATEGORIES.includes(task.statusCategory) ? task.statusCategory : 'unstarted'
  return `<span class="pill cat-${category}${context ? ' context' : ''}">${esc(task.statusName)}</span>`
}

function tagPill(tag: string): string {
  return tag ? `<span class="tag ${tag === '已开工' ? 'tag-on' : 'tag-idle'}">${esc(tag)}</span>` : ''
}

export function visible(state: UiState) {
  const all = state.tasks ?? []
  const active = normalize(state.filters, all)
  return {
    all,
    active,
    list: applyFilters(all, active),
    mineCount: all.filter((task) => task.mine).length
  }
}

export function isDefault(active: Filters): boolean {
  return (Object.keys(DEFAULT_FILTERS) as (keyof Filters)[]).every((key) => active[key] === DEFAULT_FILTERS[key])
}

/** How many filters besides the search differ from the default. */
export function changedFilters(active: Filters): number {
  return (['group', 'status', 'priority', 'space'] as const).filter((key) => active[key] !== DEFAULT_FILTERS[key]).length
}

export function renderCurrent(state: UiState): string {
  const link = state.current
  if (!link) return ''
  return `<button class="current" data-action="select" data-id="${esc(link.identifier)}">
    ${icon('link')}<span class="current-label">当前工作区</span>
    <span class="id">${esc(link.identifier)}</span><span class="title">${esc(link.title)}</span>
  </button>`
}

export function renderError(state: UiState): string {
  return state.loadError ? callout('danger', '无法读取 HiFox 任务', `<p>${esc(state.loadError)}</p>`) : ''
}

/** The two fixed teams and whether each lead bot exists yet. */
export function renderTeams(state: UiState): string {
  if (!state.teamsOpen) return ''
  const cards = TEAMS.map((team) => {
    const bot = state.bots.find((b) => b.name === team.leadBot)
    const status = bot
      ? `<span class="tag tag-on">lead bot 已创建</span>`
      : `<span class="tag tag-idle">lead bot 未创建</span>`
    const members = team.members
      .map((m) => {
        const made = state.bots.some((b) => b.name === m.bot)
        return `<li><span class="role">${esc(m.role)}</span><span class="agent">${esc(m.bot)}</span><span class="muted">${esc(m.agent)} · ${esc(m.note)}${made ? '' : ' · <b>未创建</b>'}</span></li>`
      })
      .join('')
    const hint = bot
      ? `<p class="hint">在 Orca 侧栏打开 ${esc(team.leadBot)} 的聊天说「处理 RT-1234」，或在任务详情的「开工方式」里选「交给 bot：${esc(team.leadBot)}」。</p>`
      : `<p class="hint">还没创建：在${team.machine === '本机' ? '本机' : '开发机上'}任一 bot 的聊天里让它用 <code>orca bot create --offer</code> 提议 ${esc(team.leadBot)}，再点卡片上的「创建 bot」。创建前用「${esc(team.name)}」开工，会在新工作区里临时起一个 lead 聊天。</p>`
    return `<article class="team-card">
      <header><h3>${esc(team.name)}</h3>${status}</header>
      <dl class="meta">
        <div><dt>lead</dt><dd>${esc(team.lead)}（bot：${esc(team.leadBot)}）</dd></div>
        <div><dt>运行在</dt><dd>${esc(state.bots.find((b) => b.name === team.leadBot)?.server ?? team.machine)}</dd></div>
      </dl>
      <ul class="members">${members}</ul>
      ${hint}
    </article>`
  }).join('')
  const others = state.bots.filter((b) => !TEAMS.some((t) => t.leadBot === b.name || t.members.some((m) => m.bot === b.name)))
  const otherBots = others.length
    ? `<section class="section"><p class="section-title">其他 bot</p><ul class="members">${others
        .map((b) => `<li><span class="role">${esc(b.name)}</span><span class="agent">${esc(b.agent)}</span><span class="muted">${esc(b.server ?? '本机')} · ${esc(b.specialty.slice(0, 40))}</span></li>`)
        .join('')}</ul></section>`
    : ''
  return `<section class="teams" aria-label="我的团队">
    <header class="teams-head"><h2>我的团队</h2><button class="btn ghost sm" data-action="teams-toggle">返回任务</button></header>
    <p class="hint">开发和测试优先放在配对的开发机（<code>orca serve</code> 的服务器）上，本机只做编排、读代码和审查；仓库只在本机时才在本机做重活。</p>
    <p class="hint">每个团队是同一台电脑上的三个 bot。lead 评级、出方案（L2/L3 先找你确认），把子任务交给本团队的实现和审查 bot，再集成、做六维验收。想在一个房间里看三方协作，可以在 Orca 侧栏 Bots →「新建 bot 或群组」把三个 bot 建成群组。</p>
    ${state.botsError ? callout('warning', '读取 bot 列表失败', `<p>${esc(state.botsError)}</p>`) : ''}
    ${cards}${otherBots}
  </section>`
}

export function renderToolbar(state: UiState): string {
  const { active } = visible(state)
  const changed = changedFilters(active)
  const seg = (value: 'list' | 'tree', label: string) =>
    `<button class="seg${state.view === value ? ' on' : ''}" data-action="view" data-value="${value}" aria-pressed="${state.view === value}">${label}</button>`
  return `<div class="segmented" role="group" aria-label="显示方式">${seg('list', '列表')}${seg('tree', '树状')}</div>
    <button class="btn ghost sm${changed ? ' has-changes' : ''}" data-action="filters-toggle" aria-expanded="${state.filtersOpen}">
      ${icon('filter')}筛选${changed ? `<span class="count">${changed}</span>` : ''}
    </button>
    <button class="btn ghost sm" data-action="teams-toggle" aria-pressed="${state.teamsOpen}">我的团队</button>`
}

function select(change: string, label: string, value: string, options: readonly { value: string; label: string }[], disabled = false): string {
  return `<label class="field"><span>${esc(label)}</span>
    <select data-change="${change}"${disabled ? ' disabled' : ''}>${options
      .map((o) => `<option value="${esc(o.value)}"${o.value === value ? ' selected' : ''}>${esc(o.label)}</option>`)
      .join('')}</select></label>`
}

export function renderFilters(state: UiState): string {
  if (!state.filtersOpen) return ''
  const { all, active } = visible(state)
  const spaces = spaceOptions(all)
  return `<div class="filter-grid">
    ${select('group', '状态分组', active.group, GROUPS)}
    ${select('status', '具体状态', active.status, statusOptions(all, active.group))}
    ${select('priority', '优先级', active.priority, PRIORITIES)}
    ${spaces.length > 2 ? select('space', '空间', active.space, spaces) : ''}
  </div>`
}

function row(task: HifoxTask, state: UiState, options: { depth?: number; caret?: 'open' | 'closed' | null; context?: boolean; below?: number } = {}): string {
  const { depth = 0, caret = null, context = false, below = 0 } = options
  const id = esc(task.identifier)
  const selected = state.selected === task.identifier
  const toggle = caret
    ? `<button class="caret${caret === 'open' ? ' open' : ''}" data-action="toggle" data-id="${id}" aria-label="${caret === 'open' ? '收起' : '展开'} ${id}" aria-expanded="${caret === 'open'}">${icon('chevron')}</button>`
    : state.view === 'tree'
      ? '<span class="caret-space"></span>'
      : ''
  const extra = context
    ? task.mine
      ? ''
      : `<span class="who">${esc(assigneeText(task))}</span>`
    : tagPill(startedTag(state.started[task.identifier]))
  return `<div class="row${selected ? ' selected' : ''}${context ? ' is-context' : ''}" style="--depth:${depth}">
    ${toggle}<button class="main" data-action="select" data-id="${id}"${selected ? ' aria-current="true"' : ''}>
      ${statusPill(task, context)}<span class="id">${id}</span><span class="title">${esc(task.title)}</span>${extra}${
        caret === 'closed' && below ? `<span class="below">${below}</span>` : ''
      }
    </button></div>`
}

function countMatches(node: TaskNode): number {
  return node.children.reduce((n, child) => n + (child.match ? 1 : 0) + countMatches(child), 0)
}

function treeRows(nodes: readonly TaskNode[], state: UiState, depth: number, closed: ReadonlySet<string>): string {
  return nodes
    .map((node) => {
      const branch = node.children.length > 0
      const folded = branch && closed.has(node.task.identifier)
      const self = row(node.task, state, {
        depth,
        caret: branch ? (folded ? 'closed' : 'open') : null,
        context: !node.match,
        below: countMatches(node)
      })
      return branch && !folded ? self + treeRows(node.children, state, depth + 1, closed) : self
    })
    .join('')
}

export function renderList(state: UiState): string {
  if (state.tasks === null) {
    return `<div class="skeleton" aria-label="正在读取任务">${'<div class="bar"></div>'.repeat(6)}</div>`
  }
  const { all, active, list, mineCount } = visible(state)
  if (!list.length) {
    if (state.loadError) return ''
    return mineCount > 0 && !isDefault(active)
      ? `<div class="empty"><p>没有符合筛选条件的任务</p><button class="btn outline sm" data-action="clear-filters">清除筛选</button></div>`
      : `<div class="empty"><p>没有待处理的任务</p></div>`
  }
  if (state.view === 'list') return `<div class="rows">${list.map((task) => row(task, state)).join('')}</div>`
  const forest = buildTree(all, list)
  const closed = new Set(state.collapsed)
  return `<div class="rows tree">${treeRows(forest, state, 0, closed)}</div>`
}

export function renderFooter(state: UiState): string {
  if (state.tasks === null) return ''
  const { active, list, mineCount, all } = visible(state)
  const count = list.length === mineCount ? `${mineCount} 个任务` : `${list.length} / ${mineCount} 个任务`
  let tree = ''
  if (state.view === 'tree' && list.length) {
    const forest = buildTree(all, list)
    const branches: string[] = []
    const walk = (nodes: readonly TaskNode[]) =>
      nodes.forEach((n) => {
        if (n.children.length) branches.push(n.task.identifier)
        walk(n.children)
      })
    walk(forest)
    const allClosed = branches.length > 0 && branches.every((key) => state.collapsed.includes(key))
    tree = branches.length
      ? `<button class="btn ghost sm" data-action="${allClosed ? 'expand-all' : 'collapse-all'}">${allClosed ? '展开全部' : '收起全部'}</button>`
      : ''
  }
  return `<span class="badge">${count}</span>${
    isDefault(active) ? '' : '<button class="btn ghost sm" data-action="clear-filters">清除筛选</button>'
  }<span class="spacer"></span>${tree}`
}

function callout(tone: string, title: string, body = ''): string {
  return `<div class="callout ${tone}"><p class="callout-title">${esc(title)}</p>${body}</div>`
}

function startedNote(state: UiState, identifier: string): string {
  const places = state.started[identifier]
  if (!places?.length) return ''
  const idle = places.some((place) => !place.hasAgent)
  const choice = chosenAgent(state)
  // Continuing in an existing workspace goes to the chosen team; a directly picked bot falls back to the Claude team.
  const agent = parseBotValue(choice) ? 'team-claude' : choice
  const running = state.startResult?.kind === 'running'
  const lead = leadBotFor(state, agent)
  const label = lead ? `交给 ${lead.name} 继续` : `启动 ${AGENT_OPTIONS.find((o) => o.value === agent)?.label.replace(/（.*$/, '') ?? agent}`
  const items = places
    .map(
      (place, index) => `<div class="place">
      <span class="place-label">${esc(place.label)}${place.hasAgent ? '' : '（没有 agent）'}</span>
      ${
        !place.hasAgent && agent !== 'none'
          ? `<button class="btn outline xs" data-action="start-agent" data-index="${index}"${running ? ' disabled' : ''}>${esc(label)}</button>`
          : ''
      }
      <button class="btn ghost xs" data-action="open-place" data-index="${index}">打开</button>
    </div>`
    )
    .join('')
  return callout(
    idle ? 'warning' : 'neutral',
    idle ? '已有工作区，但没有 agent 在做' : '这个任务已开工',
    `${items}<p class="hint">再次「创建工作区并开工」会因为分支 ${esc(identifier.toLowerCase())} 已存在而失败。</p>`
  )
}

function startFeedback(state: UiState, identifier: string): string {
  const result = state.startResult
  if (!result || result.identifier !== identifier) return ''
  if (result.kind === 'running') {
    return callout(
      'accent',
      `正在为 ${identifier} 创建工作区`,
      `<p><span class="spinner" aria-hidden="true"></span>${esc(result.where)}，创建 worktree 并跑项目的 setup，可能要几十秒</p>`
    )
  }
  return callout(
    result.tone,
    result.title,
    result.lines.map((line) => `<p>${esc(line)}</p>`).join('') +
      (result.open ? '<button class="btn outline xs" data-action="open-result">打开工作区</button>' : '')
  )
}

function startSection(state: UiState, task: HifoxTaskDetail, mine: boolean): string {
  if (!mine) {
    return `<p class="muted note">这是你的任务的父任务，由${esc(assigneeText(task))}负责，不能在这里开工。</p>`
  }
  if (!state.projects.length && !leadBotFor(state, chosenAgent(state))) {
    return callout('warning', '没有可用的 Git 项目', '<p>先在 Orca 里添加一个 Git 项目，或在「开工方式」里选一个 bot。</p>')
  }
  const running = state.startResult?.kind === 'running'
  const choice = chosenAgent(state)
  const bot = leadBotFor(state, choice)
  const team = teamOf(choice)
  const projectPicker = state.projects.length
    ? select('project', bot ? '优先在哪个项目做（交给 lead 参考）' : '在哪个项目开工', state.projectKey, state.projects.map((p) => ({ value: projectKey(p), label: projectLabel(p) })), running)
    : ''
  const teamHint = bot
    ? `<p class="hint">交给 ${esc(bot.name)}：它在 Bots 里新开一个聊天接手，评级、出方案（L2/L3 先找你确认），把子任务交给本团队的成员 bot。进度看 Orca 侧栏 Bots → ${esc(bot.name)}。</p>`
    : team
      ? `<p class="hint">${esc(team.leadBot)} 还没创建，这次会在新工作区里临时起一个 ${esc(team.name)} 的 lead 聊天。</p>`
      : ''
  return `<section class="start">
    ${startedNote(state, task.identifier)}
    ${select('agent', '开工方式', choice, startOptions(state), running)}
    ${team || !bot ? projectPicker : ''}
    ${teamHint}
    <button class="btn primary" data-action="start"${running ? ' disabled' : ''}>${icon('play')}${
      running ? (bot ? '正在交给 bot…' : '正在创建…') : bot ? `交给 ${esc(bot.name)}` : '创建工作区并开工'
    }</button>
    ${state.projectErrors.length ? `<p class="hint">部分远程 Orca 读取失败：${esc(state.projectErrors.join('；'))}</p>` : ''}
    ${startFeedback(state, task.identifier)}
  </section>`
}

/** The parent chain, root first, each a button that opens that task in the drawer. */
export function renderChain(task: HifoxTask, all: readonly HifoxTask[]): string {
  const chain = ancestorsOf(task, all)
  if (!chain.length) return ''
  const steps = chain
    .map(
      (parent, depth) => `<li style="--depth:${depth}">
      <button class="chain-step" data-action="select" data-id="${esc(parent.identifier)}">
        ${statusPill(parent, true)}<span class="id">${esc(parent.identifier)}</span><span class="title">${esc(parent.title)}</span>
      </button></li>`
    )
    .join('')
  return `<nav class="chain" aria-label="父任务链路"><p class="section-title">父任务链路</p><ol>${steps}
    <li class="here" style="--depth:${chain.length}" aria-current="true"><span class="id">${esc(task.identifier)}</span><span class="title">当前任务</span></li></ol></nav>`
}

function childrenSection(task: HifoxTask, state: UiState): string {
  const kids = childrenOf(task, state.tasks ?? [])
  if (!kids.length) return ''
  return `<details class="section" open><summary class="section-title">子任务（${kids.length}）</summary>
    <div class="rows">${kids
      .map(
        (kid) => `<div class="row"><button class="main" data-action="select" data-id="${esc(kid.identifier)}">
        ${statusPill(kid)}<span class="id">${esc(kid.identifier)}</span><span class="title">${esc(kid.title)}</span>${
          kid.mine ? tagPill(startedTag(state.started[kid.identifier])) : `<span class="who">${esc(assigneeText(kid))}</span>`
        }</button></div>`
      )
      .join('')}</div></details>`
}

export function renderDetail(state: UiState): string {
  const id = state.selected
  if (!id) return ''
  const all = state.tasks ?? []
  const owner = all.find((t) => t.identifier === id)
  const task = state.detail?.identifier === id ? state.detail : null
  const base: HifoxTask | undefined = task ?? owner
  const mine = owner?.mine !== false
  const head = `<header class="drawer-head">
    <button class="icon-btn" data-action="close" aria-label="关闭详情" title="关闭（Esc）">${icon('close')}</button>
    <span class="drawer-id" id="drawer-title">${esc(id)}</span>
    ${base ? `<button class="btn ghost sm" data-action="open-url" data-url="${esc(base.url)}">在 HiFox 打开${icon('external')}</button>` : ''}
  </header>`
  const meta = base
    ? `<h2 class="drawer-title">${esc(base.title)}</h2>
      <dl class="meta">
        <div><dt>状态</dt><dd>${statusPill(base)}</dd></div>
        <div><dt>负责人</dt><dd>${esc(assigneeText(base))}</dd></div>
        <div><dt>优先级</dt><dd>${esc(PRIORITY_LABEL[base.priority] ?? base.priority)}</dd></div>
      </dl>`
    : ''
  let body: string
  if (state.detailError) body = callout('danger', `${id} 读取失败`, `<p>${esc(state.detailError)}</p>`)
  else if (!task) body = `<div class="skeleton" aria-label="正在读取任务">${'<div class="bar"></div>'.repeat(4)}</div>`
  else
    body = `${startSection(state, task, mine)}
      ${owner ? childrenSection(owner, state) : ''}
      <details class="section" open><summary class="section-title">任务描述</summary>
        <div class="markdown">${task.description ? markdown(task.description.slice(0, 6000)) : '<p class="muted">（无描述）</p>'}</div>
      </details>`
  return `${head}<div class="drawer-body">${owner ? renderChain(owner, all) : ''}${meta}${body}</div>`
}

// --- A small Markdown renderer: escapes everything, then adds a fixed set of tags. ---

function emphasis(escaped: string): string {
  return escaped
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
}

function formatText(raw: string): string {
  const link = /(!?)\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|(https?:\/\/[^\s<>()]+)/g
  let out = ''
  let last = 0
  for (const match of raw.matchAll(link)) {
    out += emphasis(esc(raw.slice(last, match.index)))
    const url = match[3] ?? match[4]
    const label = match[4] ?? (match[1] ? `图片：${match[2] || url}` : match[2] || url)
    out += /^(https?:|mailto:)/i.test(url)
      ? `<a href="#" data-action="open-url" data-url="${esc(url)}">${emphasis(esc(label))}</a>`
      : emphasis(esc(label))
    last = (match.index ?? 0) + match[0].length
  }
  return out + emphasis(esc(raw.slice(last)))
}

function inline(text: string): string {
  return text
    .split(/(`[^`]+`)/)
    .map((part) => (part.length > 1 && part.startsWith('`') && part.endsWith('`') ? `<code>${esc(part.slice(1, -1))}</code>` : formatText(part)))
    .join('')
}

const TABLE_LINE = /^\s*\|.*\|\s*$/
const LIST_LINE = /^\s*([-*+]|\d+[.)])\s+(.*)$/

function table(lines: string[]): string {
  const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim())
  const body = lines.filter((line) => !/^\s*\|?\s*:?-{2,}/.test(line))
  const [head, ...rest] = body
  if (!head) return ''
  return `<div class="table-wrap"><table><thead><tr>${cells(head)
    .map((c) => `<th>${inline(c)}</th>`)
    .join('')}</tr></thead><tbody>${rest
    .map((line) => `<tr>${cells(line).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></div>`
}

export function markdown(source: string): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  const para: string[] = []
  const flush = () => {
    if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`)
    para.length = 0
  }
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const fence = line.match(/^\s*(```|~~~)/)
    if (fence) {
      flush()
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++])
      i++
      out.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`)
      continue
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      flush()
      const level = Math.min(heading[1].length + 2, 6)
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      i++
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush()
      out.push('<hr>')
      i++
      continue
    }
    if (TABLE_LINE.test(line)) {
      flush()
      const rows: string[] = []
      while (i < lines.length && TABLE_LINE.test(lines[i])) rows.push(lines[i++])
      out.push(table(rows))
      continue
    }
    const item = line.match(LIST_LINE)
    if (item) {
      flush()
      const ordered = /\d/.test(item[1])
      const items: string[] = []
      for (let m = lines[i]?.match(LIST_LINE); m; m = lines[++i]?.match(LIST_LINE)) {
        items.push(`<li>${inline(m[2].replace(/^\[( |x|X)\]\s+/, (_, c: string) => (c === ' ' ? '☐ ' : '☑ ')))}</li>`)
      }
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`)
      continue
    }
    if (/^\s*>/.test(line)) {
      flush()
      const quote: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''))
      out.push(`<blockquote>${inline(quote.join(' '))}</blockquote>`)
      continue
    }
    if (!line.trim()) flush()
    else para.push(line.trim())
    i++
  }
  flush()
  return out.join('')
}
