import { assert, test } from 'orca/testing'
import { ancestorsOf, ANY, applyFilters, branchKeys, childrenOf, buildTree, DEFAULT_FILTERS, flattenTree, normalize, spaceOptions, statusOptions } from './filters'
import type { HifoxTask } from './protocol'

const task = (
  identifier: string,
  statusName: string,
  statusCategory: string,
  priority = 'none',
  title = identifier,
  parentId: string | null = null,
  mine = true
): HifoxTask => ({ id: identifier, identifier, title, url: '', statusName, statusCategory, priority, updatedAt: '', parentId, mine, assignees: [] })
const TASKS = [
  task('RT-1', '开发中', 'started', 'high', 'Nacos 配置中心'),
  task('RT-2', '已提测', 'started', 'medium'),
  task('RT-3', '待开始', 'unstarted', 'high'),
  task('RT-4', '已完成', 'completed'),
  task('RT-5', '已取消', 'canceled'),
  task('ZS-1', '进行中', 'started', 'low')
]
const ids = (list: HifoxTask[]) => list.map((t) => t.identifier)

test('the default hides closed tasks', () => {
  assert.deepEqual(ids(applyFilters(TASKS, DEFAULT_FILTERS)), ['RT-1', 'RT-2', 'RT-3', 'ZS-1'])
})

test('groups, statuses, priority, space and search combine', () => {
  assert.deepEqual(ids(applyFilters(TASKS, { ...DEFAULT_FILTERS, group: 'closed' })), ['RT-4', 'RT-5'])
  assert.deepEqual(ids(applyFilters(TASKS, { ...DEFAULT_FILTERS, group: 'all' })).length, 6)
  assert.deepEqual(ids(applyFilters(TASKS, { ...DEFAULT_FILTERS, group: 'started', status: '已提测' })), ['RT-2'])
  assert.deepEqual(ids(applyFilters(TASKS, { ...DEFAULT_FILTERS, priority: 'high' })), ['RT-1', 'RT-3'])
  assert.deepEqual(ids(applyFilters(TASKS, { ...DEFAULT_FILTERS, space: 'ZS' })), ['ZS-1'])
  assert.deepEqual(ids(applyFilters(TASKS, { ...DEFAULT_FILTERS, query: 'nacos' })), ['RT-1'])
  assert.deepEqual(ids(applyFilters(TASKS, { ...DEFAULT_FILTERS, query: 'rt-3' })), ['RT-3'])
})

test('status options follow the group and carry counts', () => {
  assert.deepEqual(statusOptions(TASKS, 'started'), [
    { value: ANY, label: '全部状态' },
    { value: '开发中', label: '开发中（1）' },
    { value: '已提测', label: '已提测（1）' },
    { value: '进行中', label: '进行中（1）' }
  ])
  assert.deepEqual(spaceOptions(TASKS).map((o) => o.value), [ANY, 'RT', 'ZS'])
})

test('a remembered status outside the group falls back to every status', () => {
  const stale = { ...DEFAULT_FILTERS, group: 'closed', status: '开发中', priority: 'bogus' }
  assert.deepEqual(normalize(stale, TASKS), { ...DEFAULT_FILTERS, group: 'closed' })
})

test('a tree keeps each match with its ancestors and drops unrelated branches', () => {
  const all = [
    task('RT-10', '进行中', 'started', 'none', '营销活动', null, false), // someone else's parent
    task('RT-11', '开发中', 'started', 'high', '发券', 'RT-10'),
    task('RT-12', '已完成', 'completed', 'none', '返利', 'RT-10'),
    task('RT-13', '待开始', 'unstarted', 'none', '账本', 'RT-11'),
    task('RT-20', '待开始', 'unstarted')
  ]
  const forest = buildTree(all, applyFilters(all, DEFAULT_FILTERS))
  const shape = (nodes: ReturnType<typeof buildTree>): unknown =>
    nodes.map((n) => [n.task.identifier, n.match, shape(n.children)])
  // RT-12 is closed and filtered out; RT-10 stays as the path, not as a match.
  assert.deepEqual(shape(forest), [
    ['RT-10', false, [['RT-11', true, [['RT-13', true, []]]]]],
    ['RT-20', true, []]
  ])
  assert.deepEqual(branchKeys(forest), ['RT-10', 'RT-11'])
})

test('outside parents are never matched, counted or offered as filters', () => {
  const all = [task('RT-10', '进行中', 'started', 'none', 'x', null, false), task('ZS-1', '待开始', 'unstarted')]
  assert.deepEqual(ids(applyFilters(all, { ...DEFAULT_FILTERS, group: 'all' })), ['ZS-1'])
  assert.deepEqual(spaceOptions(all).map((o) => o.value), [ANY, 'ZS'])
  assert.deepEqual(statusOptions(all, 'all').map((o) => o.value), [ANY, '待开始'])
})

test('a cycle in parent links does not hang or lose tasks', () => {
  const all = [task('RT-1', '开发中', 'started', 'none', 'a', 'RT-2'), task('RT-2', '开发中', 'started', 'none', 'b', 'RT-1')]
  const forest = buildTree(all, all)
  const count = (nodes: ReturnType<typeof buildTree>): number => nodes.reduce((n, x) => n + 1 + count(x.children), 0)
  assert.equal(count(forest), 2)
})

test('flattening draws guides and skips folded subtrees', () => {
  const all = [
    task('RT-1', '开发中', 'started'),
    task('RT-2', '开发中', 'started', 'none', 'a', 'RT-1'),
    task('RT-3', '开发中', 'started', 'none', 'b', 'RT-2'),
    task('RT-4', '开发中', 'started', 'none', 'c', 'RT-1')
  ]
  const forest = buildTree(all, all)
  const draw = (closed: string[]) =>
    flattenTree(forest, new Set(closed)).map((r) => `${r.prefix}${r.folded ? '▸' : r.open ? '▾' : '·'}${r.node.task.identifier}`)
  assert.deepEqual(draw([]), ['▾RT-1', '├ ▾RT-2', '│  └ ·RT-3', '└ ·RT-4'])
  assert.deepEqual(draw(['RT-2']), ['▾RT-1', '├ ▸RT-2', '└ ·RT-4'])
  assert.equal(flattenTree(forest, new Set(['RT-1']))[0].below, 3)
})

test('ancestorsOf walks up to the root and survives a cycle', () => {
  const all = [task('RT-1', '开发中', 'started'), { ...task('RT-2', '开发中', 'started'), parentId: 'RT-1' }, { ...task('RT-3', '开发中', 'started'), parentId: 'RT-2' }]
  assert.deepEqual(ancestorsOf(all[2], all).map((t) => t.identifier), ['RT-1', 'RT-2'])
  assert.deepEqual(ancestorsOf(all[0], all), [])
  const loop = [{ ...task('A', 'x', 'started'), parentId: 'B' }, { ...task('B', 'x', 'started'), parentId: 'A' }]
  assert.deepEqual(ancestorsOf(loop[0], loop).map((t) => t.identifier), ['B'])
  assert.deepEqual(childrenOf(all[0], all).map((t) => t.identifier), ['RT-2'])
})
