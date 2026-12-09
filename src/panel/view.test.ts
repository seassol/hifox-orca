// `orca plugin test .` runs this in Node: the panel's HTML renderers, without a DOM.
import { assert, test } from 'orca/testing'
import type { HifoxTask, HifoxTaskDetail } from '../protocol'
import {
  chosenAgent,
  esc,
  initialState,
  leadBotFor,
  parseBotValue,
  renderTeams,
  markdown,
  renderChain,
  renderDetail,
  renderFooter,
  renderList,
  renderToolbar,
  type UiState
} from './view'

const base = (over: Partial<HifoxTask>): HifoxTask => ({
  id: 'x',
  identifier: 'RT-0',
  title: '',
  url: 'https://hifox.example/rt/task/RT-0',
  statusName: '开发中',
  statusCategory: 'started',
  priority: 'high',
  updatedAt: '',
  parentId: null,
  mine: true,
  assignees: ['测试'],
  ...over
})

const TASKS: HifoxTask[] = [
  base({ id: 'p0', identifier: 'RT-10', title: '营销活动', statusName: '进行中', mine: false, assignees: ['张三'] }),
  base({ id: 'c1', identifier: 'RT-11', title: '发券', parentId: 'p0' }),
  base({ id: 'c2', identifier: 'RT-12', title: '账本', statusName: '待开始', statusCategory: 'unstarted', parentId: 'c1' }),
  base({ id: 'c3', identifier: 'RT-13', title: '返利 <b>', statusName: '待开始', statusCategory: 'unstarted', parentId: 'p0' })
]

function state(over: Partial<UiState> = {}): UiState {
  return { ...initialState(), tasks: TASKS, ...over }
}

function detailState(): UiState {
  const detail: HifoxTaskDetail = { ...TASKS[1], description: '' }
  return state({ selected: 'RT-11', detail, projects: [{ id: 'p1', name: 'pipeline', hostId: 'local' }], projectKey: 'local::p1' })
}

/** Row ids in drawing order. */
const ids = (html: string) => [...html.matchAll(/data-action="select" data-id="([^"]+)"/g)].map((m) => m[1])

test('the list puts the status before the id and title, and escapes titles', () => {
  const html = renderList(state())
  // Only the person's own tasks: the outside parent is left out of the flat list.
  assert.deepEqual(ids(html), ['RT-11', 'RT-12', 'RT-13'])
  assert.match(html, /<span class="pill cat-started">开发中<\/span><span class="id">RT-11<\/span><span class="title">发券<\/span>/)
  assert.match(html, /返利 &lt;b&gt;/)
  assert.ok(!/<b>/.test(html))
  assert.match(renderFooter(state()), /3 个任务/)
})

test('the tree nests children, marks outside parents and folds', () => {
  const tree = state({ view: 'tree' })
  const html = renderList(tree)
  assert.deepEqual(ids(html), ['RT-10', 'RT-11', 'RT-12', 'RT-13'])
  assert.match(html, /is-context" style="--depth:0"/)
  assert.match(html, /<span class="who">张三<\/span>/)
  assert.match(html, /style="--depth:2"[\s\S]*RT-12/)
  assert.match(html, /aria-label="收起 RT-10"/)
  assert.match(renderFooter(tree), /收起全部/)

  const folded = state({ view: 'tree', collapsed: ['RT-10'] })
  assert.deepEqual(ids(renderList(folded)), ['RT-10'])
  // A folded parent counts the person's tasks under it.
  assert.match(renderList(folded), /<span class="below">3<\/span>/)
  assert.match(renderFooter(state({ view: 'tree', collapsed: ['RT-10', 'RT-11'] })), /展开全部/)
})

test('filters narrow the list and the toolbar counts changes', () => {
  const s = state({ filters: { ...initialState().filters, status: '待开始' } })
  assert.deepEqual(ids(renderList(s)), ['RT-12', 'RT-13'])
  assert.match(renderToolbar(s), /<span class="count">1<\/span>/)
  assert.match(renderFooter(s), /2 \/ 3 个任务/)
  assert.match(renderFooter(s), /清除筛选/)
  const none = state({ filters: { ...initialState().filters, query: '不存在' } })
  assert.match(renderList(none), /没有符合筛选条件的任务/)
})

test('the drawer shows the parent chain root first, each step opening that task', () => {
  const chain = renderChain(TASKS[2], TASKS)
  assert.deepEqual(ids(chain), ['RT-10', 'RT-11'])
  assert.match(chain, /--depth:0[\s\S]*RT-10[\s\S]*--depth:1[\s\S]*RT-11[\s\S]*class="here" style="--depth:2"[\s\S]*RT-12/)
  assert.equal(renderChain(TASKS[0], TASKS), '')
})

test('the drawer for an own task offers the start, children and description', () => {
  const detail: HifoxTaskDetail = { ...TASKS[1], description: '## 目标\n做点事 [文档](https://example.com) <script>' }
  const html = renderDetail(
    state({ selected: 'RT-11', detail, projects: [{ id: 'p1', name: 'pipeline', hostId: 'local' }], projectKey: 'local::p1' })
  )
  assert.match(html, /aria-label="关闭详情"/)
  assert.match(html, /父任务链路/)
  assert.match(html, /创建工作区并开工/)
  assert.match(html, /本机 \/ pipeline/)
  assert.match(html, /子任务（1）[\s\S]*RT-12/)
  assert.match(html, /<h4>目标<\/h4>/)
  assert.match(html, /data-action="open-url" data-url="https:\/\/example.com">文档<\/a>/)
  assert.match(html, /&lt;script&gt;/)
  assert.ok(!/<script>/.test(html))
})

test("the drawer for someone else's parent says who owns it and offers no start", () => {
  const detail: HifoxTaskDetail = { ...TASKS[0], description: '' }
  const html = renderDetail(state({ selected: 'RT-10', detail, projects: [{ id: 'p1', name: 'pipeline', hostId: 'local' }] }))
  assert.match(html, /由张三负责，不能在这里开工/)
  assert.ok(!/创建工作区并开工/.test(html))
  assert.match(html, /子任务（2）/)
  assert.match(html, /（无描述）/)
})

test('the drawer shows loading, errors and start results', () => {
  assert.match(renderDetail(state({ selected: 'RT-11' })), /正在读取任务/)
  assert.match(renderDetail(state({ selected: 'RT-11', detailError: 'boom' })), /RT-11 读取失败[\s\S]*boom/)
  const detail: HifoxTaskDetail = { ...TASKS[1], description: '' }
  const projects = [{ id: 'p1', name: 'pipeline', hostId: 'local' }]
  const running = renderDetail(
    state({ selected: 'RT-11', detail, projects, startResult: { kind: 'running', identifier: 'RT-11', where: '本机 / pipeline' } })
  )
  assert.match(running, /正在为 RT-11 创建工作区/)
  assert.match(running, /data-action="start" disabled/)
  const done = renderDetail(
    state({
      selected: 'RT-11',
      detail,
      projects,
      started: { 'RT-11': [{ workspaceId: 'w', label: 'devbox / 远程dev', environment: 'devbox', hasAgent: false }] },
      startResult: { kind: 'done', identifier: 'RT-11', tone: 'success', title: 'RT-11 已开工', lines: ['分支：rt-11'], open: { workspaceId: 'w' } }
    })
  )
  assert.match(done, /已有工作区，但没有 agent 在做/)
  // The default start is the Claude team, so an idle workspace offers to start its lead.
  assert.match(done, /启动 Claude 团队/)
  assert.match(done, /RT-11 已开工[\s\S]*分支：rt-11[\s\S]*打开工作区/)
})

test('markdown escapes HTML and only links http, https and mailto', () => {
  assert.equal(esc(`<a href="x">'&`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;')
  const html = markdown('- [ ] 待办\n- **粗体** `a<b`\n\n[坏](javascript:alert(1))\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```\n<x>\n```')
  assert.match(html, /<ul><li>☐ 待办<\/li><li><strong>粗体<\/strong> <code>a&lt;b<\/code><\/li><\/ul>/)
  assert.ok(!/javascript:/.test(html))
  assert.match(html, /<table>[\s\S]*<th>a<\/th>[\s\S]*<td>2<\/td>/)
  assert.match(html, /<pre><code>&lt;x&gt;<\/code><\/pre>/)
})

const LEADS = [
  { name: 'claude_team_lead', agent: 'claude', specialty: 'Claude 团队的 lead' },
  { name: 'codex_team_lead', agent: 'codex', specialty: 'Codex 团队的 lead', server: 'devbox' },
  { name: 'hifox', agent: 'pi', specialty: '整理 HiFox 任务', server: 'devbox' }
]

test('a team choice hands the task to its lead bot; team bots get no separate option', () => {
  const state = detailState()
  state.bots = LEADS
  const html = renderDetail(state)
  assert.match(html, /<label class="field"><span>开工方式<\/span>/)
  assert.match(html, /<option value="team-claude" selected>Claude 团队（交给 claude_team_lead）/)
  assert.match(html, /<option value="team-codex">Codex 团队（交给 codex_team_lead）/)
  assert.ok(!html.includes('bot:local:claude_team_lead'))
  assert.ok(!html.includes('bot:devbox:codex_team_lead'))
  // Other bots stay pickable directly.
  assert.match(html, /<option value="bot:devbox:hifox">交给 bot：hifox（devbox）/)
  assert.match(html, /交给 claude_team_lead<\/button>/)
  assert.match(html, /优先在哪个项目做（交给 lead 参考）/)
  assert.match(html, /Bots → claude_team_lead/)
  assert.deepEqual(leadBotFor(state, 'team-codex'), { name: 'codex_team_lead', server: 'devbox' })
})

test('without the lead bot a team falls back to a temporary lead chat in a new workspace', () => {
  const state = detailState()
  state.bots = []
  const html = renderDetail(state)
  assert.match(html, /claude_team_lead 还没创建/)
  assert.match(html, /创建工作区并开工<\/button>/)
  assert.equal(leadBotFor(state, 'team-claude'), null)
})

test('a directly picked bot hides the project picker', () => {
  const state = detailState()
  state.bots = LEADS
  state.agentChoice = 'bot:devbox:hifox'
  const html = renderDetail(state)
  assert.ok(!html.includes('在哪个项目开工'))
  assert.ok(!html.includes('优先在哪个项目做'))
  assert.match(html, /交给 hifox<\/button>/)
  assert.deepEqual(parseBotValue('bot:devbox:codex_team_lead'), { name: 'codex_team_lead', server: 'devbox' })
  assert.deepEqual(parseBotValue('bot:local:claude_team_lead'), { name: 'claude_team_lead' })
  assert.equal(parseBotValue('team-claude'), null)
})

test('an idle workspace offers to hand it to the team lead to continue', () => {
  const state = detailState()
  state.bots = LEADS
  state.started = { 'RT-11': [{ workspaceId: 'ws-1', label: '本机 / pipeline', hasAgent: false }] }
  assert.match(renderDetail(state), /data-action="start-agent" data-index="0">交给 claude_team_lead 继续<\/button>/)
})

test('a remembered bot that is gone falls back to the default team', () => {
  const state = detailState()
  state.agentChoice = 'bot:devbox:codex_team_lead'
  state.bots = []
  assert.equal(chosenAgent(state), 'team-claude')
})

test('我的团队 shows each team, its members and whether the lead bot exists', () => {
  const state = initialState()
  state.teamsOpen = true
  state.bots = LEADS.filter((b) => b.name !== 'codex_team_lead')
  const html = renderTeams(state)
  assert.match(html, /<h3>Claude 团队<\/h3><span class="tag tag-on">lead bot 已创建/)
  assert.match(html, /<h3>Codex 团队<\/h3><span class="tag tag-idle">lead bot 未创建/)
  assert.match(html, /在开发机上任一 bot 的聊天里让它用 <code>orca bot create --offer<\/code> 提议 codex_team_lead/)
  assert.match(html, /<span class="role">实现与测试<\/span><span class="agent">claude_team_dev<\/span><span class="muted">claude · 只做 lead 派来的子任务 · <b>未创建<\/b>/)
  assert.match(html, /<span class="agent">codex_team_reviewer<\/span>/)
  assert.ok(!html.includes('grok'))
  assert.match(html, /<span class="role">审查<\/span><span class="agent">claude_team_reviewer<\/span><span class="muted">codex · /)
  assert.match(html, /其他 bot.*hifox/s)
  assert.equal(renderTeams({ ...state, teamsOpen: false }), '')
})
