// Paired remote Orca servers (`orca serve` on another machine). The plugin host API only lists
// this machine's projects, so the worker reaches remote ones through the local `orca` CLI.
import { existsSync } from 'node:fs'
import type { GitProject } from './protocol'
import type { RunCli } from './hifox'

/** Orca sets ORCA_CLI_COMMAND for processes it starts; fall back to the app bundle on macOS. */
export function resolveOrca(): string {
  const fromEnv = process.env.ORCA_CLI_COMMAND?.trim()
  if (fromEnv) return fromEnv
  const bundled = '/Applications/Orca.app/Contents/Resources/bin/orca'
  return existsSync(bundled) ? bundled : 'orca'
}

type Envelope<T> = { ok?: boolean; result?: T; error?: { code?: string; message?: string } }

function parse<T>(out: string): T {
  const envelope = JSON.parse(out) as Envelope<T>
  if (envelope.ok === false || envelope.result === undefined) {
    throw new Error(envelope.error?.message ?? 'orca 命令失败')
  }
  return envelope.result
}

export async function listEnvironments(run: RunCli): Promise<string[]> {
  const result = parse<{ environments: { name: string }[] }>(await run(['environment', 'list', '--json']))
  return result.environments.map((env) => env.name).filter(Boolean)
}

export async function listRemoteProjects(run: RunCli, environment: string): Promise<GitProject[]> {
  const result = parse<{ repos: { id: string; displayName: string; kind: string; hidden?: boolean | null }[] }>(
    await run(['repo', 'list', '--environment', environment, '--json'])
  )
  return result.repos
    .filter((repo) => repo.kind === 'git' && !repo.hidden)
    .map((repo) => ({ id: repo.id, name: repo.displayName, hostId: null, environment }))
}

/** Every reachable environment's projects; one unreachable server is reported, not fatal. */
export async function allRemoteProjects(run: RunCli): Promise<{ projects: GitProject[]; errors: string[] }> {
  let environments: string[]
  try {
    environments = await listEnvironments(run)
  } catch (error) {
    return { projects: [], errors: [`读取远程 Orca 列表失败：${error instanceof Error ? error.message : String(error)}`] }
  }
  const results = await Promise.allSettled(environments.map((env) => listRemoteProjects(run, env)))
  const projects: GitProject[] = []
  const errors: string[] = []
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') projects.push(...result.value)
    else errors.push(`${environments[index]}：${result.reason instanceof Error ? result.reason.message : String(result.reason)}`)
  })
  return { projects, errors }
}

export type Surface = 'chat' | 'terminal'

export type RemoteCreate = {
  /** A paired server's name, or undefined for this machine's own Orca. */
  environment?: string
  repoId: string
  name: string
  agent?: string
  prompt?: string
  surface?: Surface
}

function target(environment?: string): string[] {
  return environment ? ['--environment', environment] : []
}

/** Creates the worktree, here or on a paired server, and returns its worktree id (`repoId::path`). */
export async function createRemoteWorkspace(run: RunCli, input: RemoteCreate): Promise<string> {
  const args = [
    'worktree', 'create',
    ...target(input.environment),
    '--repo', `id:${input.repoId}`,
    '--name', input.name,
    '--no-parent',
    // Show it in Orca, as a local start does with `open: true`.
    '--activate',
    '--json'
  ]
  if (input.agent) {
    args.push('--agent', input.agent, '--prompt', input.prompt ?? '')
    if (input.surface) args.push('--surface', input.surface)
  }
  const result = parse<{ worktree: { id: string } }>(await run(args))
  return result.worktree.id
}

export async function renameRemoteWorkspace(
  run: RunCli,
  environment: string,
  worktreeId: string,
  name: string
): Promise<void> {
  parse(await run(['worktree', 'set', '--environment', environment, '--worktree', `id:${worktreeId}`, '--display-name', name, '--json']))
}

export type RemoteWorktree = { id: string; repoId: string; branch: string; displayName: string }

/** Every worktree on one paired server, for finding tasks that already have a workspace. */
export async function listRemoteWorktrees(run: RunCli, environment: string): Promise<RemoteWorktree[]> {
  const result = parse<{ worktrees: { id: string; repoId: string; branch: string | null; displayName?: string }[] }>(
    await run(['worktree', 'list', '--environment', environment, '--json'])
  )
  return result.worktrees.map((w) => ({
    id: w.id,
    repoId: w.repoId,
    branch: w.branch ?? '',
    displayName: w.displayName ?? ''
  }))
}

export async function activateRemoteWorkspace(run: RunCli, environment: string, worktreeId: string): Promise<void> {
  parse(await run(['worktree', 'activate', '--environment', environment, '--worktree', `id:${worktreeId}`, '--json']))
}

/** Worktree ids (`repoId::path`) that have an agent, on this machine or one paired server. */
export async function worktreesWithAgents(run: RunCli, environment?: string): Promise<Set<string>> {
  const args = ['agent', 'list', ...(environment ? ['--environment', environment] : []), '--json']
  const result = parse<{ agents: { worktreeId?: string | null }[] }>(await run(args))
  return new Set(result.agents.map((a) => a.worktreeId ?? '').filter(Boolean))
}

/** Starts an agent in an existing worktree, here or on a paired server. `worktree` is a CLI selector. */
export async function launchRemoteAgent(
  run: RunCli,
  input: { environment?: string; worktree: string; agent: string; prompt: string; surface?: Surface }
): Promise<void> {
  parse(
    await run([
      'agent', 'launch',
      ...target(input.environment),
      '--worktree', input.worktree,
      '--agent', input.agent,
      '--prompt', input.prompt,
      ...(input.surface ? ['--surface', input.surface] : []),
      '--focus',
      '--json'
    ])
  )
}

export type Bot = { name: string; agent: string; specialty: string; server?: string }

/** Bots this Orca can reach: its own and, with `server`, those on paired servers. */
export async function listBots(run: RunCli): Promise<Bot[]> {
  const result = parse<{ bots: { name: string; agent?: string; specialty?: string; paused?: boolean; server?: { on?: string } }[] }>(
    await run(['bot', 'list', '--json'])
  )
  return result.bots
    .filter((b) => !b.paused)
    .map((b) => ({ name: b.name, agent: b.agent ?? '', specialty: b.specialty ?? '', ...(b.server?.on ? { server: b.server.on } : {}) }))
}

/**
 * Hands a task to a bot as a new chat of its own; the bot takes it over.
 *
 * Orca titles a `--chat new` chat "<sender label>: <subject>", and a CLI sender's label is
 * "your owner's agent", so the task number would sit behind that prefix. Orca has no flag to
 * drop it, so the new chat is renamed to the plain subject right after. Returns a warning
 * when that rename did not happen; the hand-off itself has already gone through by then.
 */
export async function handToBot(
  run: RunCli,
  input: { bot: string; server?: string; subject: string; body: string; findKey?: string }
): Promise<{ renameWarning?: string; viaHome?: boolean }> {
  const sentAt = Date.now()
  let receipt: { message?: { to_handle?: string } }
  try {
    receipt = parse<{ message?: { to_handle?: string } }>(
      await run([
        'orchestration', 'send',
        ...(input.server ? ['--on', input.server] : []),
        '--to', `bot:${input.bot}`,
        '--type', 'handoff',
        '--chat', 'new',
        '--subject', input.subject,
        '--body', input.body,
        '--full',
        '--json'
      ])
    )
  } catch (error) {
    // A plugin worker is no Orca terminal or chat, so orchestration mail has no sender and is
    // refused (no_active_sender_terminal). Borrowing another pane's handle with --from would act
    // on that pane's mailbox, so post into the bot's Home Chat instead: `agent send` needs no sender.
    if (!/no_active_sender_terminal|calling terminal/i.test(error instanceof Error ? error.message : String(error))) throw error
    await sendToHome(run, input)
    return { viaHome: true }
  }
  try {
    let chat = sessionOf(receipt.message?.to_handle)
    // Mail to a paired server is carried there after the send returns, so its chat can lag a moment.
    for (let attempt = 0; input.server && !chat && attempt < 5; attempt++) {
      if (attempt > 0) await delay(1000)
      chat = await newestChatWith(run, input.server, input.bot, input.findKey ?? input.subject, sentAt)
    }
    if (!chat) return { renameWarning: '没找到新建的聊天，标题保持 Orca 默认' }
    await renameChat(run, chat, input.subject, input.server)
    return {}
  } catch (error) {
    return { renameWarning: `聊天改名失败：${error instanceof Error ? error.message : String(error)}` }
  }
}

const SESSION_PREFIX = 'orca_session_id:'

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function sessionOf(handle?: string): string | undefined {
  return handle?.startsWith(SESSION_PREFIX) ? handle.slice(SESSION_PREFIX.length) : undefined
}

/** A paired server's receipt names no chat, so find the bot's newest chat that mentions the task. */
async function newestChatWith(run: RunCli, environment: string, bot: string, key: string, since: number): Promise<string | undefined> {
  const result = parse<{ chats: { id: string; title?: string | null; home?: boolean; lastActivityAt?: number }[] }>(
    await run(['bot', 'chats', '--environment', environment, '--bot', bot, '--json'])
  )
  return result.chats
    .filter((c) => !c.home && (c.title ?? '').includes(key) && (c.lastActivityAt ?? 0) >= since - 60_000)
    .sort((a, b) => (b.lastActivityAt ?? 0) - (a.lastActivityAt ?? 0))[0]?.id
}

export async function renameChat(run: RunCli, sessionId: string, name: string, environment?: string): Promise<void> {
  parse(await run(['chat', 'rename', ...target(environment), '--session', sessionId, '--name', name, '--json']))
}

/** Posts a hand-off into the bot's Home Chat as a message, which wakes it. */
async function sendToHome(run: RunCli, input: { bot: string; server?: string; subject: string; body: string }): Promise<void> {
  const chats = parse<{ chats: { id: string; home?: boolean }[] }>(
    await run(['bot', 'chats', ...target(input.server), '--bot', input.bot, '--json'])
  )
  const home = chats.chats.find((c) => c.home)?.id
  if (!home) throw new Error(`${input.bot} 没有可用的主聊天`)
  const text = [
    `【交接】${input.subject}`,
    '请为这个任务新开一个你自己的聊天来处理（orca orchestration send --to bot:<你自己的名字> --type handoff --chat new，标题用上面的任务编号和标题），在那个聊天里汇报进度。',
    '',
    input.body
  ].join('\n')
  parse(await run(['agent', 'send', ...target(input.server), home, '--text', text, '--json']))
}
