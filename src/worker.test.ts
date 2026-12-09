// Runs the worker over a mock host with a fake hifox CLI, so no network or real tasks are touched.
import { assert, beforeEach, mockHost, mountWorker, test } from 'orca/testing'
import { parentCache, type RunCli } from './hifox'
import type { OrcaWorkerApi } from 'orca/worker'
import { activateWith, identifierOfBranch } from './worker'

// The parent cache lives for the worker's life; each test starts clean.
beforeEach(() => parentCache.clear())

const PARENT_ID = '9434c9d6-da20-4e17-b522-ee215d13b0b3'

const RAW = [
  { id: '1', identifier: 'RT-1', title: '已完成任务', url: 'https://hifox.example/rt/task/RT-1', status: { name: '已完成', category: 'completed' }, priority: 'none', updatedAt: '2026-12-05T00:00:00Z' },
  { id: '2', assignees: [{ type: 'member', id: 'u-me' }, { type: 'member', id: 'u-gone' }], identifier: 'RT-2', title: '开发中任务', url: 'https://hifox.example/rt/task/RT-2', status: { name: '开发中', category: 'started' }, priority: 'high', updatedAt: '2026-12-01T00:00:00Z' },
  { id: '3', identifier: 'RT-3', title: '待开始任务', url: 'https://hifox.example/rt/task/RT-3', status: { name: '待开始', category: 'unstarted' }, priority: 'low', updatedAt: '2026-12-06T00:00:00Z', parentTaskId: PARENT_ID }
]
const OUTSIDE = { id: PARENT_ID, identifier: 'RT-1024', title: '营销活动', url: 'u', status: { name: '进行中', category: 'started' }, priority: 'none', updatedAt: '', parentTaskId: null, assignees: [{ type: 'member', id: 'u-xu' }] }

function fakeCli(calls: string[][]): RunCli {
  return async (args) => {
    calls.push(args)
    const key = args.slice(0, 2).join(' ')
    if (key === 'auth status') return JSON.stringify({ authenticated: true, name: '测试', email: 'me@example.com' })
    if (key === 'organization people') return JSON.stringify([{ userId: 'u-me', name: '测试' }, { userId: 'u-xu', name: '张三' }])
    if (key === 'task list') return JSON.stringify(RAW)
    if (key === 'task view') {
      if (args[2] === PARENT_ID) return JSON.stringify(OUTSIDE)
      const raw = RAW.find((t) => t.identifier === args[2])
      if (!raw) throw new Error('task not found')
      return JSON.stringify({ ...raw, description: '做点事' })
    }
    if (key === 'task edit') return '{}'
    throw new Error(`unexpected: ${args.join(' ')}`)
  }
}

/** A stand-in for the local `orca` CLI with one paired server, `devbox`. */
type OrcaOptions = { unreachable?: boolean; createError?: string; launchError?: string; renameError?: string; noSender?: boolean }

function fakeOrca(calls: string[][], options: OrcaOptions = {}): RunCli {
  const ok = (result: unknown) => JSON.stringify({ ok: true, result })
  return async (args) => {
    calls.push(args)
    const key = args.slice(0, 2).join(' ')
    if (key === 'environment list') return ok({ environments: [{ name: 'devbox' }] })
    if (key === 'repo list') {
      if (options.unreachable) return JSON.stringify({ ok: false, error: { code: 'runtime_unavailable', message: 'devbox offline' } })
      return ok({
        repos: [
          { id: 'r1', displayName: '远程dev', kind: 'git', hidden: null },
          { id: 'r2', displayName: 'scratch', kind: 'folder', hidden: null }
        ]
      })
    }
    if (key === 'worktree create') {
      if (options.createError) return JSON.stringify({ ok: false, error: { code: 'x', message: options.createError } })
      return ok({ worktree: { id: 'r1::/home/x/rt-2' } })
    }
    if (key === 'worktree set') return ok({ worktree: { id: 'r1::/home/x/rt-2' } })
    if (key === 'worktree list') {
      return ok({
        worktrees: [
          { id: 'r1::/home/x', repoId: 'r1', branch: 'refs/heads/master' },
          { id: 'r1::/home/x/rt-3', repoId: 'r1', branch: 'refs/heads/rt-3' }
        ]
      })
    }
    if (key === 'worktree activate') return ok({ activated: true })
    if (key === 'agent list') {
      return ok({ agents: args.includes('--environment') ? [] : [{ worktreeId: 'p1::/w' }] })
    }
    if (key === 'bot list') {
      return ok({
        bots: [
          { name: 'claude_team_lead', agent: 'claude', specialty: 'lead', paused: false },
          { name: 'codex_team_lead', agent: 'codex', specialty: 'lead', paused: false, server: { name: 'devbox', on: 'devbox' } },
          { name: 'old_bot', agent: 'pi', specialty: 'x', paused: true }
        ]
      })
    }
    if (key === 'orchestration send') {
      // What Orca answers a caller that is no Orca terminal or chat, such as a plugin worker.
      if (options.noSender) {
        return JSON.stringify({
          ok: false,
          error: {
            code: 'no_active_sender_terminal',
            message: 'Could not determine the calling terminal for this orchestration command. Pass --from with your own terminal\'s handle.'
          }
        })
      }
      // A local bot's receipt names the new chat; a paired server's does not.
      return ok({ message: { id: 'msg_1', ...(args.includes('--on') ? {} : { to_handle: 'orca_session_id:chat-local' }) } })
    }
    if (key === 'agent send') return ok({ status: 'accepted' })
    if (key === 'bot chats') {
      return ok({
        chats: [
          { id: 'chat-home', title: 'Home', home: true, lastActivityAt: Date.now() },
          { id: 'chat-old', title: "your owner's agent: RT-3 待开始任务", lastActivityAt: Date.now() - 3_600_000 },
          { id: 'chat-remote', title: "your owner's agent: RT-3 待开始任务", lastActivityAt: Date.now() }
        ]
      })
    }
    if (key === 'chat rename') {
      if (options.renameError) return JSON.stringify({ ok: false, error: { code: 'x', message: options.renameError } })
      return ok({ name: args[args.indexOf('--name') + 1], applied: true })
    }
    if (key === 'agent launch') {
      if (options.launchError) return JSON.stringify({ ok: false, error: { code: 'x', message: options.launchError } })
      return ok({ launched: true })
    }
    throw new Error(`unexpected orca: ${args.join(' ')}`)
  }
}

const CAPS = [
  'storage:own', 'settings:own', 'workspace:read', 'workspace:write', 'workspace:create', 'agent:launch', 'notifications:show'
]

async function start(
  settings: Record<string, string> = {},
  orcaOptions: OrcaOptions = {}
) {
  const calls: string[][] = []
  const orcaCalls: string[][] = []
  const host = mockHost({
    capabilities: CAPS,
    settings,
    results: {
      'project.list': {
        projects: [
          { id: 'p1', name: 'pipeline', kind: 'git', hostId: 'local', path: '/x' },
          { id: 'p2', name: 'notes', kind: 'folder', hostId: 'local', path: '/y' }
        ],
        truncated: false
      },
      'workspace.create': { workspaceId: 'ws-1', terminalId: 't-1' },
      'workspace.rename': { name: 'x' },
      'workspace.open': { opened: true },
      'agent.launch': { terminalId: 't-9' },
      'notifications.show': { delivered: true },
      'workspace.list': {
        workspaces: [
          { id: 'ws-9', kind: 'worktree', name: 'RT-2 x', project: 'pipeline', projectId: 'p1', path: '/w', branch: 'refs/heads/rt-2', hostId: 'local' },
          { id: 'ws-8', kind: 'worktree', name: 'main', project: 'pipeline', projectId: 'p1', path: '/m', branch: 'refs/heads/main', hostId: 'local' }
        ],
        truncated: false
      },
      'workspace.readContext': { workspaceId: 'ws-1', branch: 'rt-2', displayName: 'RT-2', terminals: [] }
    }
  })
  const worker = await mountWorker({ default: (orca: OrcaWorkerApi) => activateWith(orca, () => fakeCli(calls), fakeOrca(orcaCalls, orcaOptions)) }, {
    host,
    events: ['workspace.removed']
  })
  return { worker, host, calls, orcaCalls }
}

test('lists every task for the signed-in member, started first', async () => {
  const { worker, calls } = await start()
  const all = await worker.request('hifox.tasks')
  assert.deepEqual(all.tasks.map((t) => [t.identifier, t.mine]), [['RT-2', true], ['RT-3', true], ['RT-1', true], ['RT-1024', false]])
  assert.equal(all.tasks.find((t) => t.identifier === 'RT-3')?.parentId, PARENT_ID)
  assert.deepEqual(all.tasks.find((t) => t.identifier === 'RT-2')?.assignees, ['测试', '未知成员'])
  assert.deepEqual(all.tasks.find((t) => t.identifier === 'RT-1024')?.assignees, ['张三'])
  assert.deepEqual(all.tasks.find((t) => t.identifier === 'RT-1')?.assignees, [])
  assert.deepEqual((await worker.request('hifox.task', { identifier: 'RT-2' })).task?.assignees, ['测试', '未知成员'])
  assert.ok(calls.some((c) => c.includes('--assignee') && c.includes('member:me@example.com')))

  // A second load reuses the cached parent.
  await worker.request('hifox.tasks')
  assert.equal(calls.filter((c) => c[1] === 'view' && c[2] === PARENT_ID).length, 1)
  assert.deepEqual(worker.refusals, [])
})

test('maps task branches to their workspaces, local and remote', async () => {
  const { worker } = await start()
  assert.deepEqual(await worker.request('hifox.startedMap'), {
    started: {
      'RT-2': [{ workspaceId: 'ws-9', label: '本机 / pipeline', hasAgent: true }],
      'RT-3': [{ workspaceId: 'r1::/home/x/rt-3', environment: 'devbox', label: 'devbox / 远程dev', hasAgent: false }]
    }
  })
  assert.equal(identifierOfBranch('refs/heads/rt-1202'), 'RT-1202')
  assert.equal(identifierOfBranch('feat/rt-1202'), null)
  assert.equal(identifierOfBranch('master'), null)
})

test('opens a workspace locally or on its server', async () => {
  const { worker, host, orcaCalls } = await start()
  assert.deepEqual(await worker.request('orca.openWorkspace', { workspaceId: 'ws-1' }), {})
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'ws-1' }])
  assert.deepEqual(await worker.request('orca.openWorkspace', { workspaceId: 'r1::/x', environment: 'devbox' }), {})
  assert.deepEqual(orcaCalls.at(-1), ['worktree', 'activate', '--environment', 'devbox', '--worktree', 'id:r1::/x', '--json'])
})

test('pages through more than one CLI page', async () => {
  const pages: string[] = []
  const many = Array.from({ length: 203 }, (_, i) => ({ ...RAW[1], id: String(i), identifier: `RT-${i + 10}` }))
  const host = mockHost({ capabilities: CAPS })
  const worker = await mountWorker(
    {
      default: (orca: OrcaWorkerApi) =>
        activateWith(orca, () => async (args) => {
          if (args[1] === 'status') return JSON.stringify({ authenticated: true, email: 'me@example.com' })
          if (args[0] === 'organization') return '[]'
          const offset = Number(args[args.indexOf('--offset') + 1])
          pages.push(String(offset))
          return JSON.stringify(many.slice(offset, offset + 200))
        }, fakeOrca([]))
    },
    { host }
  )
  const answer = await worker.request('hifox.tasks')
  assert.equal(answer.tasks.length, 203)
  assert.deepEqual(pages, ['0', '200'])
})

test('offers local and paired remote git projects', async () => {
  const { worker } = await start()
  assert.deepEqual(await worker.request('orca.projects'), {
    projects: [
      { id: 'p1', name: 'pipeline', hostId: 'local' },
      { id: 'r1', name: '远程dev', hostId: null, environment: 'devbox' }
    ]
  })
})

test('an unreachable remote is reported without hiding local projects', async () => {
  const { worker } = await start({}, { unreachable: true })
  const answer = (await worker.request('orca.projects')) as { projects: unknown[]; errors?: string[] }
  assert.equal(answer.projects.length, 1)
  assert.deepEqual(answer.errors, ['devbox：devbox offline'])
})

test('start on a remote project goes through the orca CLI', async () => {
  const { worker, host, orcaCalls } = await start({ agent: 'claude' })
  const answer = await worker.request('hifox.start', {
    identifier: 'RT-2',
    projectId: 'r1',
    hostId: null,
    environment: 'devbox'
  })
  assert.deepEqual(answer, { workspaceId: 'r1::/home/x/rt-2', where: 'devbox / 远程dev', branch: 'rt-2', agent: 'Claude Code（聊天）' })
  assert.equal(host.callsOf('workspace.create').length, 0)

  const create = orcaCalls.find((c) => c[0] === 'worktree' && c[1] === 'create')!
  assert.deepEqual(create.slice(0, 11), [
    'worktree', 'create', '--environment', 'devbox', '--repo', 'id:r1', '--name', 'rt-2', '--no-parent', '--activate', '--json'
  ])
  assert.equal(create[create.indexOf('--agent') + 1], 'claude')
  assert.equal(create[create.indexOf('--surface') + 1], 'chat')
  assert.match(create[create.indexOf('--prompt') + 1], /<hifox-task-description>/)

  const rename = orcaCalls.find((c) => c[0] === 'worktree' && c[1] === 'set')!
  assert.deepEqual(rename, [
    'worktree', 'set', '--environment', 'devbox', '--worktree', 'id:r1::/home/x/rt-2',
    '--display-name', 'RT-2 开发中任务', '--json'
  ])
  assert.equal(worker.posts[0].event, 'hifox.started')
  // Remote workspaces are not stored as links.
  assert.deepEqual(host.data().storage.links ?? {}, {})
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(host.callsOf('notifications.show'), [
    { title: 'RT-2 已开工', body: 'devbox / 远程dev，分支 rt-2；已启动 Claude Code（聊天）' }
  ])
})

test('an existing branch explains that the task may already be started', async () => {
  const { worker } = await start({}, { createError: "a branch named 'rt-2' already exists" })
  const answer = await worker.request('hifox.start', { identifier: 'RT-2', projectId: 'r1', hostId: null, environment: 'devbox' })
  assert.match(answer.error ?? '', /^在 devbox \/ 远程dev 创建工作区失败（分支 rt-2 已存在，这个任务可能已经开过工）/)
})

test('a local chat start creates the workspace, then opens the agent as a chat through the CLI', async () => {
  const { worker, host, orcaCalls } = await start({ agent: 'claude' })
  const answer = await worker.request('hifox.start', { identifier: 'RT-2', projectId: 'p1', hostId: 'local' })
  assert.equal(answer.agent, 'Claude Code（聊天）')
  const create = host.callsOf('workspace.create')[0] as Record<string, unknown>
  assert.equal(create.agent, undefined)
  const launch = orcaCalls.find((c) => c[0] === 'agent' && c[1] === 'launch')!
  assert.deepEqual(launch.slice(0, 6), ['agent', 'launch', '--worktree', 'id:ws-1', '--agent', 'claude'])
  assert.equal(launch[launch.indexOf('--surface') + 1], 'chat')
  assert.match(launch[launch.indexOf('--prompt') + 1], /<hifox-task-description>/)
})

test('a failed chat launch keeps the workspace, warns and leaves the status', async () => {
  const { worker, calls } = await start({ agent: 'claude' }, { launchError: 'chat unavailable' })
  const answer = await worker.request('hifox.start', { identifier: 'RT-2', projectId: 'p1', hostId: 'local' })
  assert.equal(answer.workspaceId, 'ws-1')
  assert.equal(answer.agent, null)
  assert.match(answer.warning ?? '', /启动 agent 失败：chat unavailable/)
  assert.ok(!calls.some((c) => c[1] === 'edit'))
})

test('start creates a workspace with the agent prompt, links it and moves status', async () => {
  const { worker, host, calls } = await start({ agent: 'codex', startStatus: '进行中', surface: 'terminal' })
  const answer = await worker.request('hifox.start', { identifier: 'RT-2', projectId: 'p1', hostId: 'local' })
  assert.deepEqual(answer, { workspaceId: 'ws-1', where: '本机 / pipeline', branch: 'rt-2', agent: 'Codex（终端）', statusChanged: '进行中' })

  const create = host.callsOf('workspace.create')[0] as Record<string, unknown>
  assert.equal(create.name, 'rt-2')
  assert.equal(create.agent, 'codex')
  assert.match(String(create.prompt), /RT-2/)
  assert.match(String(create.prompt), /<hifox-task-description>\n做点事\n<\/hifox-task-description>/)
  assert.ok(calls.some((c) => c.join(' ') === 'task edit RT-2 --status 进行中 --output json'))
  assert.equal(worker.posts[0].event, 'hifox.started')

  const current = await worker.request('hifox.currentLink')
  assert.equal(current.link?.identifier, 'RT-2')

  await worker.emit('workspace.removed', { workspaceId: 'ws-1', kind: 'worktree', path: '/w' })
  assert.deepEqual(await worker.request('hifox.currentLink'), { link: null })
  assert.deepEqual(worker.refusals, [])
})

test('defaults: the Claude team lead starts as a chat with the team prompt, and the task moves to 开发中', async () => {
  const { worker, calls, orcaCalls } = await start()
  const answer = await worker.request('hifox.start', { identifier: 'RT-3', projectId: 'p1', hostId: 'local' })
  assert.equal(answer.agent, 'Claude 团队（lead：Claude Code）（聊天）')
  assert.equal(answer.statusChanged, '开发中')
  assert.ok(calls.some((c) => c.join(' ') === 'task edit RT-3 --status 开发中 --output json'))
  const launch = orcaCalls.find((c) => c[0] === 'agent' && c[1] === 'launch')!
  assert.equal(launch[launch.indexOf('--agent') + 1], 'claude')
  const prompt = launch[launch.indexOf('--prompt') + 1]
  assert.match(prompt, /^你是 Claude 团队 的 lead。按 team-dev skill/)
  assert.match(prompt, /L2\/L3 的技术方案先给用户确认/)
  assert.match(prompt, /<hifox-task-description>/)
})

test('the Codex team runs a Codex lead; a single agent gets no team prompt', async () => {
  const { worker, orcaCalls } = await start()
  await worker.request('hifox.start', { identifier: 'RT-2', projectId: 'p1', hostId: 'local', agent: 'team-codex' })
  await worker.request('hifox.start', { identifier: 'RT-3', projectId: 'p1', hostId: 'local', agent: 'claude' })
  const launches = orcaCalls.filter((c) => c[0] === 'agent' && c[1] === 'launch')
  assert.equal(launches[0][launches[0].indexOf('--agent') + 1], 'codex')
  assert.match(launches[0][launches[0].indexOf('--prompt') + 1], /^你是 Codex 团队 的 lead/)
  assert.equal(launches[1][launches[1].indexOf('--agent') + 1], 'claude')
  assert.ok(!/lead/.test(launches[1][launches[1].indexOf('--prompt') + 1]))
})

test('a per-start agent overrides the setting; unknown names fall back to it', async () => {
  const { worker, host } = await start({ agent: 'claude', surface: 'terminal' })
  await worker.request('hifox.start', { identifier: 'RT-2', projectId: 'p1', hostId: 'local', agent: 'codex' })
  await worker.request('hifox.start', { identifier: 'RT-3', projectId: 'p1', hostId: 'local', agent: 'rm -rf' })
  assert.deepEqual(host.callsOf('workspace.create').map((c) => (c as Record<string, unknown>).agent), ['codex', 'claude'])
})

test('starts an agent in an existing workspace, local or remote', async () => {
  const { worker, host, orcaCalls, calls } = await start()
  // Chat (the default): a plugin workspace id is already a CLI selector.
  assert.deepEqual(
    await worker.request('hifox.startAgent', { identifier: 'RT-3', workspaceId: 'identity:wt2:local:abc', agent: 'claude' }),
    { agent: 'Claude Code（聊天）', statusChanged: '开发中' }
  )
  const local = orcaCalls.find((c) => c[0] === 'agent' && c[1] === 'launch')!
  assert.deepEqual(local.slice(0, 6), ['agent', 'launch', '--worktree', 'identity:wt2:local:abc', '--agent', 'claude'])
  assert.equal(local[local.indexOf('--surface') + 1], 'chat')
  assert.match(local[local.indexOf('--prompt') + 1], /<hifox-task-description>/)
  assert.equal(host.callsOf('agent.launch').length, 0)

  await worker.request('hifox.startAgent', { identifier: 'RT-3', workspaceId: 'r1::/x/rt-3', environment: 'devbox', agent: 'codex' })
  const remote = orcaCalls.filter((c) => c[0] === 'agent' && c[1] === 'launch')[1]
  assert.deepEqual(remote.slice(0, 8), ['agent', 'launch', '--environment', 'devbox', '--worktree', 'id:r1::/x/rt-3', '--agent', 'codex'])
  assert.match(remote[remote.indexOf('--prompt') + 1], /RT-3/)
  assert.equal(calls.filter((c) => c[1] === 'edit').length, 2)

  assert.match((await worker.request('hifox.startAgent', { identifier: 'RT-3', workspaceId: 'ws-9', agent: 'none' })).error ?? '', /不支持/)
})

test('the terminal setting keeps local launches on the host API', async () => {
  const { worker, host, orcaCalls } = await start({ surface: 'terminal' })
  await worker.request('hifox.startAgent', { identifier: 'RT-3', workspaceId: 'ws-9', agent: 'claude' })
  assert.equal((host.callsOf('agent.launch')[0] as { workspaceId: string }).workspaceId, 'ws-9')
  assert.ok(!orcaCalls.some((c) => c[0] === 'agent' && c[1] === 'launch'))
})

test('start leaves status alone when no status is set and skips the agent on none', async () => {
  const { worker, host, calls } = await start({ agent: 'none', startStatus: '' })
  assert.deepEqual(await worker.request('hifox.start', { identifier: 'RT-3', projectId: 'p1', hostId: null }), {
    workspaceId: 'ws-1',
    where: '本机 / pipeline',
    branch: 'rt-3',
    agent: null
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal((host.callsOf('notifications.show')[0] as { body: string }).body, '本机 / pipeline，分支 rt-3；未启动 agent')
  const create = host.callsOf('workspace.create')[0] as Record<string, unknown>
  assert.equal(create.agent, undefined)
  assert.equal(create.hostId, undefined)
  assert.ok(!calls.some((c) => c[1] === 'edit'))
})

test('refuses identifiers that are not task keys', async () => {
  const { worker, calls } = await start()
  const answer = await worker.request('hifox.task', { identifier: '--status=x' })
  assert.match(answer.error ?? '', /不是有效的任务编号/)
  assert.ok(!calls.some((c) => c[1] === 'view'))
})

test('reports a signed-out CLI', async () => {
  const host = mockHost({ capabilities: CAPS })
  const worker = await mountWorker(
    { default: (orca: OrcaWorkerApi) => activateWith(orca, () => async () => JSON.stringify({ authenticated: false })) },
    { host }
  )
  const answer = await worker.request('hifox.whoami')
  assert.equal(answer.ok, false)
  assert.match(answer.error ?? '', /hifox login/)
})

test('lists reachable bots, skipping paused ones', async () => {
  const { worker } = await start()
  assert.deepEqual(await worker.request('orca.bots'), {
    bots: [
      { name: 'claude_team_lead', agent: 'claude', specialty: 'lead' },
      { name: 'codex_team_lead', agent: 'codex', specialty: 'lead', server: 'devbox' }
    ]
  })
})

test('hands a task to a bot on a paired server as a new chat, and moves the status', async () => {
  const { worker, orcaCalls, calls, host } = await start()
  const answer = await worker.request('hifox.handToBot', { identifier: 'RT-3', bot: 'codex_team_lead', server: 'devbox' })
  assert.deepEqual(answer, { statusChanged: '开发中' })
  const send = orcaCalls.find((c) => c[0] === 'orchestration' && c[1] === 'send')!
  assert.deepEqual(send.slice(0, 12), [
    'orchestration', 'send', '--on', 'devbox', '--to', 'bot:codex_team_lead', '--type', 'handoff', '--chat', 'new', '--subject', 'RT-3 待开始任务'
  ])
  const body = send[send.indexOf('--body') + 1]
  assert.match(body, /team-dev skill/)
  assert.match(body, /<hifox-task-description>/)
  assert.ok(calls.some((c) => c.join(' ') === 'task edit RT-3 --status 开发中 --output json'))
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal((host.callsOf('notifications.show')[0] as { title: string }).title, 'RT-3 已交给 codex_team_lead')
  // The paired server's new chat is found by the task number and renamed to start with it.
  assert.deepEqual(orcaCalls.find((c) => c[0] === 'bot' && c[1] === 'chats'), ['bot', 'chats', '--environment', 'devbox', '--bot', 'codex_team_lead', '--json'])
  assert.deepEqual(orcaCalls.find((c) => c[0] === 'chat' && c[1] === 'rename'), [
    'chat', 'rename', '--environment', 'devbox', '--session', 'chat-remote', '--name', 'RT-3 待开始任务', '--json'
  ])
})

test('a local hand-off renames the new chat from the receipt, without looking it up', async () => {
  const { worker, orcaCalls } = await start()
  assert.deepEqual(await worker.request('hifox.handToBot', { identifier: 'RT-3', bot: 'claude_team_lead' }), { statusChanged: '开发中' })
  assert.ok(!orcaCalls.some((c) => c[0] === 'bot' && c[1] === 'chats'))
  assert.deepEqual(orcaCalls.find((c) => c[0] === 'chat' && c[1] === 'rename'), [
    'chat', 'rename', '--session', 'chat-local', '--name', 'RT-3 待开始任务', '--json'
  ])
})

test('a failed chat rename keeps the hand-off and the status change, and warns', async () => {
  const { worker } = await start({}, { renameError: 'no such chat' })
  const answer = await worker.request('hifox.handToBot', { identifier: 'RT-3', bot: 'claude_team_lead' })
  assert.equal(answer.statusChanged, '开发中')
  assert.match(answer.warning ?? '', /聊天改名失败：no such chat/)
})

test('refuses bot and server names that could become flags', async () => {
  const { worker, orcaCalls } = await start()
  assert.match((await worker.request('hifox.handToBot', { identifier: 'RT-3', bot: '--evil' })).error ?? '', /不是有效的 bot 名字/)
  assert.match((await worker.request('hifox.handToBot', { identifier: 'RT-3', bot: 'ok', server: 'a b' })).error ?? '', /不是有效的服务器名/)
  assert.ok(!orcaCalls.some((c) => c[1] === 'send'))
})

test('a hand-off tells the lead bot which project or existing workspace the person picked', async () => {
  const { worker, orcaCalls } = await start()
  await worker.request('hifox.handToBot', {
    identifier: 'RT-3',
    bot: 'claude_team_lead',
    project: { id: 'r1', name: 'demo-repo', environment: 'devbox' }
  })
  await worker.request('hifox.handToBot', {
    identifier: 'RT-3',
    bot: 'claude_team_lead',
    workspace: { workspaceId: 'identity:wt2:local:abc', label: '本机 / 日常问题' }
  })
  await worker.request('hifox.handToBot', { identifier: 'RT-3', bot: 'claude_team_lead' })
  const bodies = orcaCalls.filter((c) => c[1] === 'send').map((c) => c[c.indexOf('--body') + 1])
  assert.match(bodies[0], /主人选的项目：devbox \/ demo-repo（repoId r1）/)
  assert.match(bodies[1], /主人指定在已有工作区继续：本机 \/ 日常问题（工作区 id:identity:wt2:local:abc，在本机）/)
  assert.match(bodies[2], /主人没指定项目/)
  assert.ok(bodies.every((b) => /拆分派工给本团队成员 bot/.test(b)))
})

test('a plugin worker without an Orca terminal hands off through the bot Home Chat instead of failing', async () => {
  const { worker, orcaCalls, host } = await start({}, { noSender: true })
  const answer = await worker.request('hifox.handToBot', { identifier: 'RT-3', bot: 'codex_team_lead', server: 'devbox' })
  assert.equal(answer.error, undefined)
  assert.equal(answer.viaHome, true)
  assert.equal(answer.statusChanged, '开发中')
  const send = orcaCalls.find((c) => c[0] === 'agent' && c[1] === 'send')!
  assert.deepEqual(send.slice(0, 5), ['agent', 'send', '--environment', 'devbox', 'chat-home'])
  const text = send[send.indexOf('--text') + 1]
  assert.match(text, /^【交接】RT-3 待开始任务/)
  assert.match(text, /新开一个你自己的聊天/)
  assert.match(text, /<hifox-task-description>/)
  // No other pane's handle is borrowed with --from.
  assert.ok(!orcaCalls.some((c) => c.includes('--from')))
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.match((host.callsOf('notifications.show')[0] as { body: string }).body, /主聊天/)
})
