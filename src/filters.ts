// Panel-side task filters. The worker returns every task once; filtering here keeps
// switching filters instant and needs no extra CLI calls.
import type { HifoxTask } from './protocol'

/** Status groups, keyed by HiFox's own status categories. */
export const GROUPS = [
  { value: 'active', label: '待处理（进行中 + 未开始）', categories: ['started', 'unstarted', 'backlog'] },
  { value: 'started', label: '进行中', categories: ['started'] },
  { value: 'unstarted', label: '未开始', categories: ['unstarted', 'backlog'] },
  { value: 'closed', label: '已关闭（完成 + 取消）', categories: ['completed', 'canceled'] },
  { value: 'all', label: '全部', categories: null }
] as const

export const PRIORITIES = [
  { value: 'any', label: '全部优先级' },
  { value: 'urgent', label: '紧急' },
  { value: 'high', label: '高' },
  { value: 'medium', label: '中' },
  { value: 'low', label: '低' },
  { value: 'none', label: '无优先级' }
] as const

export const PRIORITY_LABEL: Record<string, string> = Object.fromEntries(
  PRIORITIES.filter((p) => p.value !== 'any').map((p) => [p.value, p.label])
)

/** Select options must have a non-empty value, so "every status/space" is this. */
export const ANY = '*'

export type Filters = {
  /** One of GROUPS' values. */
  group: string
  /** A status name such as 「已提测」, or ANY for every status in the group. */
  status: string
  /** One of PRIORITIES' values. */
  priority: string
  /** The identifier prefix (`RT`), or ANY for every space. */
  space: string
  /** Matches the identifier or the title, case-insensitive. */
  query: string
}

export const DEFAULT_FILTERS: Filters = { group: 'active', status: ANY, priority: 'any', space: ANY, query: '' }

export function spaceOf(task: HifoxTask): string {
  return task.identifier.split('-')[0]
}

function inGroup(task: HifoxTask, group: string): boolean {
  const found = GROUPS.find((g) => g.value === group) ?? GROUPS[0]
  return found.categories === null || (found.categories as readonly string[]).includes(task.statusCategory)
}

/** Only the person's own tasks are filtered and counted; outside parents only group them. */
export function applyFilters(tasks: readonly HifoxTask[], filters: Filters): HifoxTask[] {
  const query = filters.query.trim().toLowerCase()
  return tasks.filter(
    (task) =>
      task.mine &&
      inGroup(task, filters.group) &&
      (filters.status === ANY || task.statusName === filters.status) &&
      (filters.priority === 'any' || task.priority === filters.priority) &&
      (filters.space === ANY || spaceOf(task) === filters.space) &&
      (!query || task.identifier.toLowerCase().includes(query) || task.title.toLowerCase().includes(query))
  )
}

export type Option = { value: string; label: string }

/** Status names that exist in the chosen group, with how many tasks each holds. */
export function statusOptions(tasks: readonly HifoxTask[], group: string): Option[] {
  const counts = new Map<string, number>()
  for (const task of tasks) {
    if (task.mine && inGroup(task, group)) counts.set(task.statusName, (counts.get(task.statusName) ?? 0) + 1)
  }
  return [
    { value: ANY, label: '全部状态' },
    ...[...counts].map(([name, count]) => ({ value: name, label: `${name}（${count}）` }))
  ]
}

/** Spaces the person has tasks in; the picker only shows when there is more than one. */
export function spaceOptions(tasks: readonly HifoxTask[]): Option[] {
  const counts = new Map<string, number>()
  for (const task of tasks) if (task.mine) counts.set(spaceOf(task), (counts.get(spaceOf(task)) ?? 0) + 1)
  return [
    { value: ANY, label: '全部空间' },
    ...[...counts].map(([space, count]) => ({ value: space, label: `${space}（${count}）` }))
  ]
}

/** Keeps a remembered status only while the group still contains it. */
export function normalize(filters: Filters, tasks: readonly HifoxTask[]): Filters {
  const statuses = statusOptions(tasks, filters.group).map((o) => o.value)
  const spaces = spaceOptions(tasks).map((o) => o.value)
  return {
    ...DEFAULT_FILTERS,
    ...filters,
    group: GROUPS.some((g) => g.value === filters.group) ? filters.group : DEFAULT_FILTERS.group,
    status: statuses.includes(filters.status) ? filters.status : ANY,
    priority: PRIORITIES.some((p) => p.value === filters.priority) ? filters.priority : 'any',
    space: spaces.includes(filters.space) ? filters.space : ANY
  }
}

export type TaskNode = {
  task: HifoxTask
  /** True when the task matches the filters; false for an ancestor kept only as the path. */
  match: boolean
  children: TaskNode[]
}

/**
 * The matching tasks with every ancestor on their path, as a forest. `tasks` is the whole set
 * (outside parents included); `matching` is what `applyFilters` kept. Order follows `tasks`.
 */
export function buildTree(tasks: readonly HifoxTask[], matching: readonly HifoxTask[]): TaskNode[] {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const matched = new Set(matching.map((task) => task.id))
  const keep = new Set<string>()
  for (const task of matching) {
    let current: HifoxTask | undefined = task
    const seen = new Set<string>()
    while (current && !seen.has(current.id)) {
      seen.add(current.id)
      keep.add(current.id)
      current = current.parentId ? byId.get(current.parentId) : undefined
    }
  }
  const nodes = new Map<string, TaskNode>()
  for (const task of tasks) {
    if (keep.has(task.id)) nodes.set(task.id, { task, match: matched.has(task.id), children: [] })
  }
  const roots: TaskNode[] = []
  for (const node of nodes.values()) {
    const parent = node.task.parentId ? nodes.get(node.task.parentId) : undefined
    if (parent && !inCycle(node.task, byId)) parent.children.push(node)
    else roots.push(node)
  }
  return roots
}

/** True when walking up from `task` comes back to it; HiFox forbids that, but stay safe. */
function inCycle(task: HifoxTask, byId: Map<string, HifoxTask>): boolean {
  const seen = new Set<string>([task.id])
  let current = task.parentId ? byId.get(task.parentId) : undefined
  while (current) {
    if (seen.has(current.id)) return current.id === task.id
    seen.add(current.id)
    current = current.parentId ? byId.get(current.parentId) : undefined
  }
  return false
}

/** Keys of nodes that have children, to open every branch that leads to a match. */
export function branchKeys(nodes: readonly TaskNode[]): string[] {
  return nodes.flatMap((node) =>
    node.children.length ? [node.task.identifier, ...branchKeys(node.children)] : []
  )
}

export type TreeRow = {
  node: TaskNode
  /** Box-drawing guides before the title: `├ `, `│  └ `. Empty for a root. */
  prefix: string
  /** Has children and is collapsed: the row shows `▸` and its subtree is left out. */
  folded: boolean
  /** Has children and is open: the row shows `▾`. */
  open: boolean
  /** How many of the person's matching tasks sit below, collapsed or not. */
  below: number
}

function countMatches(node: TaskNode): number {
  return node.children.reduce((n, child) => n + (child.match ? 1 : 0) + countMatches(child), 0)
}

/** The forest as table rows in display order, skipping what sits under a collapsed row. */
export function flattenTree(forest: readonly TaskNode[], collapsed: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = []
  const walk = (nodes: readonly TaskNode[], guides: string) => {
    nodes.forEach((node, index) => {
      const last = index === nodes.length - 1
      const branch = node.children.length > 0
      const folded = branch && collapsed.has(node.task.identifier)
      rows.push({
        node,
        prefix: `${guides}${last ? '└ ' : '├ '}`,
        folded,
        open: branch && !folded,
        below: countMatches(node)
      })
      if (branch && !folded) walk(node.children, `${guides}${last ? '   ' : '│  '}`)
    })
  }
  // Roots carry no guide; their children start the lines.
  forest.forEach((root) => {
    const branch = root.children.length > 0
    const folded = branch && collapsed.has(root.task.identifier)
    rows.push({ node: root, prefix: '', folded, open: branch && !folded, below: countMatches(root) })
    if (branch && !folded) walk(root.children, '')
  })
  return rows
}

/** The parent chain of `task`, root first and its own parent last; stops on a missing parent or a cycle. */
export function ancestorsOf(task: HifoxTask, all: readonly HifoxTask[]): HifoxTask[] {
  const byId = new Map(all.map((t) => [t.id, t]))
  const chain: HifoxTask[] = []
  const seen = new Set([task.id])
  let parent = task.parentId ? byId.get(task.parentId) : undefined
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id)
    chain.unshift(parent)
    parent = parent.parentId ? byId.get(parent.parentId) : undefined
  }
  return chain
}

/** Direct children of `task` among the loaded tasks, in list order. */
export function childrenOf(task: HifoxTask, all: readonly HifoxTask[]): HifoxTask[] {
  return all.filter((t) => t.parentId === task.id && t.id !== task.id)
}
