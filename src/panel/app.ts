// The HiFox panel page: list or tree on the left, task details in a drawer that slides in from
// the right. The worker (src/worker.ts) runs the hifox and orca CLIs; this page only asks it.
import type { OrcaFrameApi } from 'orca/frame'
import { DEFAULT_FILTERS, type Filters } from '../filters'
import type { StartedAt } from '../protocol'
import {
  chosenAgent,
  initialState,
  leadBotFor,
  parseBotValue,
  projectKey,
  projectLabel,
  renderCurrent,
  renderDetail,
  renderError,
  renderFilters,
  renderFooter,
  renderList,
  renderTeams,
  renderToolbar,
  visible,
  type UiState
} from './view'

const orca = (window as unknown as { orca: OrcaFrameApi }).orca
const state: UiState = initialState()

/** UI choices kept in the plugin's storage; the worker's own keys (`links`) are left alone. */
const PREFS = 'ui.prefs'
type Prefs = Pick<UiState, 'filters' | 'view' | 'collapsed' | 'filtersOpen' | 'projectKey' | 'agentChoice'>

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// --- Painting. Each part is redrawn on its own so scroll positions and the search box survive. ---

let lastFocus: HTMLElement | null = null

function paint(): void {
  $('who').textContent = state.who ? `${state.who} 名下的任务` : ''
  $('refresh').toggleAttribute('disabled', state.loading)
  $('refresh').classList.toggle('spinning', state.loading)
  $('current').innerHTML = renderCurrent(state)
  $('error').innerHTML = renderError(state)
  const { mineCount } = visible(state)
  const controls = state.tasks !== null && mineCount > 0
  $('controls').hidden = !controls
  $('toolbar').innerHTML = renderToolbar(state)
  $('filters').innerHTML = renderFilters(state)
  const search = $<HTMLInputElement>('search')
  if (document.activeElement !== search && search.value !== state.filters.query) search.value = state.filters.query
  // 「我的团队」 replaces the list while open.
  $('teams').innerHTML = renderTeams(state)
  $('list').hidden = state.teamsOpen
  $('footer').hidden = state.teamsOpen
  $('list').innerHTML = state.teamsOpen ? '' : renderList(state)
  $('footer').innerHTML = state.teamsOpen ? '' : renderFooter(state)
  paintDrawer()
}

function paintDrawer(): void {
  const drawer = $('drawer')
  const open = state.selected !== null
  const body = drawer.querySelector<HTMLElement>('.drawer-body')
  const scroll = body?.scrollTop ?? 0
  const focused = document.activeElement as HTMLElement | null
  const focusKey = focused?.dataset.change ?? focused?.dataset.action ?? null
  drawer.innerHTML = renderDetail(state)
  const fresh = drawer.querySelector<HTMLElement>('.drawer-body')
  if (fresh && drawer.dataset.for === state.selected) fresh.scrollTop = scroll
  drawer.dataset.for = state.selected ?? ''
  // Keep keyboard focus on the same control across a redraw.
  if (focusKey && drawer.contains(focused) === false && open) {
    drawer.querySelector<HTMLElement>(`[data-change="${focusKey}"],[data-action="${focusKey}"]`)?.focus()
  }
  document.body.classList.toggle('drawer-open', open)
  drawer.setAttribute('aria-hidden', String(!open))
  $('scrim').hidden = !open
  $('main').toggleAttribute('inert', open)
}

// --- Prefs ---

async function loadPrefs(): Promise<void> {
  try {
    const saved = (await orca.storage.get(PREFS)) as Partial<Prefs> | null
    if (!saved) return
    if (saved.filters) state.filters = { ...DEFAULT_FILTERS, ...saved.filters }
    if (saved.view === 'list' || saved.view === 'tree') state.view = saved.view
    if (Array.isArray(saved.collapsed)) state.collapsed = saved.collapsed.filter((k) => typeof k === 'string')
    state.filtersOpen = saved.filtersOpen === true
    if (typeof saved.projectKey === 'string') state.projectKey = saved.projectKey
    if (typeof saved.agentChoice === 'string') state.agentChoice = saved.agentChoice
  } catch {
    // Defaults are fine.
  }
}

let saveTimer: ReturnType<typeof setTimeout> | undefined
function savePrefs(): void {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    const prefs: Prefs = {
      filters: state.filters,
      view: state.view,
      collapsed: state.collapsed,
      filtersOpen: state.filtersOpen,
      projectKey: state.projectKey,
      agentChoice: state.agentChoice
    }
    orca.storage.set(PREFS, prefs as never).catch(() => {})
  }, 300)
}

function setFilter(patch: Partial<Filters>): void {
  state.filters = { ...state.filters, ...patch }
  savePrefs()
  paint()
}

// --- Worker calls ---

async function refresh(): Promise<void> {
  state.loading = true
  paint()
  try {
    // Outside parents are looked up one by one the first time, so allow more than 30 s.
    const answer = await orca.plugin.request('hifox.tasks', undefined, { timeoutMs: 90_000 })
    state.tasks = answer.tasks
    state.loadError = answer.error ?? null
  } catch (error) {
    state.loadError = errorText(error)
    state.tasks ??= []
  } finally {
    state.loading = false
    paint()
  }
  void loadStarted()
}

async function loadStarted(): Promise<void> {
  try {
    state.started = (await orca.plugin.request('hifox.startedMap', undefined, { timeoutMs: 60_000 })).started
    paint()
  } catch {
    // Markers are a hint; the list works without them.
  }
}

async function loadProjects(): Promise<void> {
  try {
    // Remote servers answer over the network, so allow more than the default 30 s.
    const answer = await orca.plugin.request('orca.projects', undefined, { timeoutMs: 60_000 })
    state.projects = answer.projects
    state.projectErrors = answer.errors ?? []
    if (!answer.projects.some((p) => projectKey(p) === state.projectKey) && answer.projects[0]) {
      state.projectKey = projectKey(answer.projects[0])
    }
  } catch (error) {
    state.projectErrors = [`读取项目失败：${errorText(error)}`]
  }
  paint()
}

async function loadBots(): Promise<void> {
  try {
    const answer = await orca.plugin.request('orca.bots', undefined, { timeoutMs: 60_000 })
    state.bots = answer.bots
    state.botsError = answer.error ?? null
  } catch (error) {
    state.botsError = errorText(error)
  }
  paint()
}

/** Hands the selected task to a lead bot, with the chosen project or an existing workspace. */
async function handToBot(place?: StartedAt): Promise<void> {
  const task = state.detail
  const choice = chosenAgent(state)
  const bot = leadBotFor(state, parseBotValue(choice) && place ? 'team-claude' : choice)
  if (!task || !bot || state.startResult?.kind === 'running') return
  const project = place ? undefined : state.projects.find((p) => projectKey(p) === state.projectKey)
  const where = `bot ${bot.name}（${bot.server ?? '本机'}）`
  state.startResult = { kind: 'running', identifier: task.identifier, where }
  paintDrawer()
  const answer = await orca.plugin
    .request(
      'hifox.handToBot',
      {
        identifier: task.identifier,
        bot: bot.name,
        ...(bot.server ? { server: bot.server } : {}),
        ...(place
          ? { workspace: { workspaceId: place.workspaceId, label: place.label, ...(place.environment ? { environment: place.environment } : {}) } }
          : project
            ? { project: { id: project.id, name: project.name, ...(project.environment ? { environment: project.environment } : {}) } }
            : {})
      },
      { timeoutMs: 90_000 }
    )
    .catch((error) => ({ error: errorText(error) }) as { error: string; statusChanged?: string; warning?: string; viaHome?: boolean })
  state.startResult = answer.error
    ? { kind: 'done', identifier: task.identifier, tone: 'danger', title: '交给 bot 失败', lines: [answer.error] }
    : {
        kind: 'done',
        identifier: task.identifier,
        tone: answer.warning ? 'warning' : 'success',
        title: `${task.identifier} 已交给 ${bot.name}`,
        lines: [
          answer.viaHome
            ? `已发到 ${where} 的主聊天，它会为这个任务新开一个聊天接手`
            : place
              ? `${where} 会在新聊天里接手，在已有工作区「${place.label}」继续`
              : `${where} 会在新聊天里接手：评级、出方案（L2/L3 先找你确认），子任务交给本团队成员 bot`,
          `在 Orca 侧栏 Bots → ${bot.name} 查看进度`,
          answer.statusChanged ? `任务状态已改为「${answer.statusChanged}」` : answer.warning ?? '任务状态未改动'
        ]
      }
  if (!answer.error && answer.statusChanged) void refresh()
  paintDrawer()
}

async function loadCurrent(): Promise<void> {
  try {
    state.current = (await orca.plugin.request('hifox.currentLink')).link
    paint()
  } catch {
    // The worker restarts on reload; the next workspace change asks again.
  }
}

/** The list row that opened the drawer, by task id: the list redraws, so the element itself goes stale. */
let opener: string | null = null

async function select(identifier: string): Promise<void> {
  const wasOpen = state.selected !== null
  if (!wasOpen) opener = lastFocus?.dataset.id ?? null
  state.selected = identifier
  state.detail = null
  state.detailError = null
  // Keep a running or finished start visible only for its own task.
  if (state.startResult?.identifier !== identifier) state.startResult = null
  paint()
  if (!wasOpen) $('drawer').querySelector<HTMLElement>('[data-action="close"]')?.focus()
  let answer
  try {
    answer = await orca.plugin.request('hifox.task', { identifier })
  } catch (error) {
    answer = { error: errorText(error) }
  }
  if (state.selected !== identifier) return
  state.detail = answer.task ?? null
  state.detailError = answer.error ?? null
  paintDrawer()
}

function closeDrawer(): void {
  if (state.selected === null) return
  state.selected = null
  paint()
  const row = opener ? $('list').querySelector<HTMLElement>(`.main[data-id="${CSS.escape(opener)}"]`) : null
  ;(row ?? $('search')).focus()
  opener = null
}

async function start(): Promise<void> {
  // A team or a bot choice goes to a lead bot; only a missing team lead falls back to a new workspace.
  if (leadBotFor(state, chosenAgent(state))) return handToBot()
  const task = state.detail
  const project = state.projects.find((p) => projectKey(p) === state.projectKey)
  if (!task || !project || state.startResult?.kind === 'running') return
  const where = projectLabel(project)
  state.startResult = { kind: 'running', identifier: task.identifier, where }
  paintDrawer()
  try {
    const answer = await orca.plugin.request(
      'hifox.start',
      {
        identifier: task.identifier,
        projectId: project.id,
        hostId: project.hostId,
        ...(project.environment ? { environment: project.environment } : {}),
        agent: chosenAgent(state)
      },
      { timeoutMs: 120_000 }
    )
    if (answer.error || !answer.workspaceId) {
      state.startResult = { kind: 'done', identifier: task.identifier, tone: 'danger', title: '开工失败', lines: [answer.error ?? '没有返回工作区'] }
    } else {
      // Without an agent nobody works on the task yet: say so instead of 「已开工」.
      state.startResult = {
        kind: 'done',
        identifier: task.identifier,
        tone: !answer.agent || answer.warning ? 'warning' : 'success',
        title: answer.agent ? `${task.identifier} 已开工` : `${task.identifier} 只建了工作区，还没有 agent 在做`,
        lines: [
          `位置：${answer.where ?? where}`,
          `分支：${answer.branch ?? task.identifier.toLowerCase()}`,
          answer.agent
            ? `已启动 ${answer.agent}，任务描述已作为初始 prompt 发给它`
            : '未启动 agent：在「开工方式」里选一个团队或 agent，或在上方「已有工作区」里直接启动',
          answer.statusChanged ? `任务状态已改为「${answer.statusChanged}」` : answer.warning ?? '任务状态未改动'
        ],
        open: { workspaceId: answer.workspaceId, ...(project.environment ? { environment: project.environment } : {}) }
      }
      if (answer.statusChanged) void refresh()
      else void loadStarted()
    }
  } catch (error) {
    state.startResult = { kind: 'done', identifier: task.identifier, tone: 'danger', title: '开工失败', lines: [errorText(error)] }
  }
  paintDrawer()
}

async function startAgentIn(identifier: string, place: StartedAt): Promise<void> {
  if (state.startResult?.kind === 'running') return
  const choice = chosenAgent(state)
  if (leadBotFor(state, parseBotValue(choice) ? 'team-claude' : choice)) return handToBot(place)
  const agent = chosenAgent(state)
  state.startResult = { kind: 'running', identifier, where: place.label }
  paintDrawer()
  const answer = await orca.plugin
    .request(
      'hifox.startAgent',
      { identifier, workspaceId: place.workspaceId, agent, ...(place.environment ? { environment: place.environment } : {}) },
      { timeoutMs: 120_000 }
    )
    .catch((error) => ({ error: errorText(error) }) as { error: string; agent?: string; statusChanged?: string; warning?: string })
  if (answer.error) {
    state.startResult = { kind: 'done', identifier, tone: 'danger', title: '启动 agent 失败', lines: [answer.error] }
  } else {
    state.startResult = {
      kind: 'done',
      identifier,
      tone: answer.warning ? 'warning' : 'success',
      title: `${identifier} 已开工`,
      lines: [
        `位置：${place.label}（现有工作区）`,
        `已启动 ${answer.agent}，任务描述已作为初始 prompt 发给它`,
        answer.statusChanged ? `任务状态已改为「${answer.statusChanged}」` : answer.warning ?? '任务状态未改动'
      ],
      open: { workspaceId: place.workspaceId, ...(place.environment ? { environment: place.environment } : {}) }
    }
    if (answer.statusChanged) void refresh()
    else void loadStarted()
  }
  paintDrawer()
}

async function openWorkspace(target: { workspaceId: string; environment?: string }): Promise<void> {
  const answer = await orca.plugin.request('orca.openWorkspace', target).catch((error) => ({ error: errorText(error) }))
  if (answer.error && state.startResult?.kind === 'done') {
    state.startResult = { ...state.startResult, lines: [...state.startResult.lines, `打开工作区失败：${answer.error}`] }
    paintDrawer()
  }
}

function openUrl(url: string): void {
  if (!orca.shell) return
  void orca.shell.openExternal(url).catch(() => {})
}

function toggleBranch(identifier: string): void {
  state.collapsed = state.collapsed.includes(identifier)
    ? state.collapsed.filter((k) => k !== identifier)
    : [...state.collapsed, identifier]
  savePrefs()
  paint()
}

function treeBranches(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('#list .caret')).map((el) => el.dataset.id ?? '').filter(Boolean)
}

// --- Events ---

document.addEventListener('focusin', (event) => {
  const target = event.target as HTMLElement
  if (!$('drawer').contains(target)) lastFocus = target
})

document.addEventListener('click', (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-action]')
  if (!target || target.hasAttribute('disabled')) return
  const { action, id, value, index, url } = target.dataset
  if (target.tagName === 'A') event.preventDefault()
  // A press on a row inside the list remembers it, so closing the drawer returns focus there.
  if (action === 'select' && !$('drawer').contains(target)) lastFocus = target
  const places = state.selected ? state.started[state.selected] ?? [] : []
  switch (action) {
    case 'refresh':
      void refresh()
      void loadCurrent()
      return
    case 'select':
      if (id) void select(id)
      return
    case 'close':
      closeDrawer()
      return
    case 'toggle':
      if (id) toggleBranch(id)
      return
    case 'view':
      state.view = value === 'tree' ? 'tree' : 'list'
      savePrefs()
      paint()
      return
    case 'teams-toggle':
      state.teamsOpen = !state.teamsOpen
      if (state.teamsOpen) void loadBots()
      paint()
      return
    case 'filters-toggle':
      state.filtersOpen = !state.filtersOpen
      savePrefs()
      paint()
      return
    case 'clear-filters':
      state.filters = DEFAULT_FILTERS
      $<HTMLInputElement>('search').value = ''
      savePrefs()
      paint()
      return
    case 'collapse-all':
      state.collapsed = treeBranches()
      savePrefs()
      paint()
      return
    case 'expand-all':
      state.collapsed = []
      savePrefs()
      paint()
      return
    case 'start':
      void start()
      return
    case 'start-agent': {
      const place = places[Number(index)]
      if (place && state.selected) void startAgentIn(state.selected, place)
      return
    }
    case 'open-place': {
      const place = places[Number(index)]
      if (place) void openWorkspace({ workspaceId: place.workspaceId, ...(place.environment ? { environment: place.environment } : {}) })
      return
    }
    case 'open-result':
      if (state.startResult?.kind === 'done' && state.startResult.open) void openWorkspace(state.startResult.open)
      return
    case 'open-url':
      if (url) openUrl(url)
      return
  }
})

document.addEventListener('change', (event) => {
  const target = event.target as HTMLSelectElement
  const value = target.value
  switch (target.dataset.change) {
    case 'group':
      // A status from the old group rarely exists in the new one.
      setFilter({ group: value, status: DEFAULT_FILTERS.status })
      return
    case 'status':
      setFilter({ status: value })
      return
    case 'priority':
      setFilter({ priority: value })
      return
    case 'space':
      setFilter({ space: value })
      return
    case 'project':
      state.projectKey = value
      savePrefs()
      paintDrawer()
      return
    case 'agent':
      state.agentChoice = value
      savePrefs()
      paintDrawer()
      return
  }
})

$<HTMLInputElement>('search').addEventListener('input', (event) => {
  setFilter({ query: (event.target as HTMLInputElement).value })
})

$('scrim').addEventListener('click', closeDrawer)

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.selected !== null) {
    event.preventDefault()
    closeDrawer()
    return
  }
  // Up and down move between rows in the list.
  const row = (event.target as HTMLElement).closest?.('#list .main, .drawer .rows .main')
  if (row && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    const scope = row.closest('.rows')
    const all = scope ? Array.from(scope.querySelectorAll<HTMLElement>('.main')) : []
    const next = all[all.indexOf(row as HTMLElement) + (event.key === 'ArrowDown' ? 1 : -1)]
    if (next) {
      event.preventDefault()
      next.focus()
    }
  }
})

// --- Start ---

async function boot(): Promise<void> {
  await loadPrefs()
  paint()
  orca.plugin.on('hifox.started', ({ link }) => {
    // A remote workspace is not the one focused here, so only local starts become current.
    if (!link.environment) {
      state.current = link
      paint()
    }
  })
  try {
    orca.on('workspace.changed', () => void loadCurrent())
  } catch {
    // Without workspace:read the banner just never updates.
  }
  orca.plugin
    .request('hifox.whoami')
    .then((answer) => {
      state.who = answer.ok ? (answer.name ?? answer.email ?? null) : null
      if (!answer.ok) state.loadError = answer.error ?? 'hifox 不可用'
      paint()
    })
    .catch((error) => {
      state.loadError = errorText(error)
      paint()
    })
  orca.settings
    .get('agent')
    .then((value) => {
      if (typeof value === 'string') {
        state.agentSetting = value
        paintDrawer()
      }
    })
    .catch(() => {})
  void refresh()
  void loadProjects()
  void loadCurrent()
  void loadBots()
}

void boot()
