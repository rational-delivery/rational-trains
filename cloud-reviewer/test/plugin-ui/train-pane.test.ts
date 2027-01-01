import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

type Train = Record<string, unknown> & { train: number, state: string }
type World = { name: string, trains: Train[], waiting: Record<string, unknown>[], badge: string | null, ribbon: boolean, terminal: boolean, waits: string | null, next?: string, release?: unknown, star?: unknown }

const AT = '2026-11-27T12:00:00.000Z'
const STAGES = [['go', '●'], ['cars', '●◐○'], ['checks', '○○○'], ['review', '○○○'], ['triage', '○'], ['release', '○○'], ['stats', '○'], ['retro', '○'], ['arrived', '○'], ['manual', '○']]
const progress = (current: string) => ({ stages: STAGES.map(([name, dots]) => ({ name, dots, ...(name === 'cars' ? { count: '1/3' } : {}) })), done: 2.5, of: 17, pct: 14, current })
const ROLES = { conductor: { model: 'opus-5-5' }, developers: { model: 'opus-5-5', effort: 'high' } }
const CARS = [{ car: 14, state: 'merged', title: 'Switch on the analysers' }, { car: 15, state: 'working', title: 'Blank keys' }, { car: 17, state: 'planned', title: 'Status line' }]
const BASE = { version: '0.1.3', kind: 'standard', short_name: 'Analysers On', go: 'xx', cars: CARS, manual: null, closeout: null, gate: null, roles: ROLES, heartbeat: { at: AT, line: '1 of 3 merged; 15 in review' }, progress: progress('cars') }
const RUNNING: Train = { ...BASE, train: 16, state: 'running' }
const MANUAL = { open: [{ rule: 'step', what: '16:7.1 "run the migration"', step_id: '16:7.1', kind: 'migration', blocks: null }], done: [], unread: [] }

const WORLDS: World[] = [
  { name: 'running', trains: [RUNNING], waiting: [], badge: 'RUNNING', ribbon: true, terminal: true, waits: null },
  { name: 'waits', trains: [{ ...BASE, train: 22, state: 'draft', go: '--', short_name: 'Second Hand', heartbeat: null, progress: progress('go') }], waiting: [{ kind: 'go', train: 22, car: null, what: '2 of 2 go boxes unticked', since: AT }], badge: 'WAITS FOR YOU', ribbon: true, terminal: false, waits: '• 2 of 2 go boxes unticked', next: '👉 Next for [#22](https://github.com/acme/shop/issues/22): your go, tick its go boxes (0 of 2 ticked)' },
  { name: 'fail', trains: [{ ...RUNNING, gate: { verdict: 'STOP', car: 15, reason: 'a real P2', at: AT } }], waiting: [], badge: 'GATE FAIL', ribbon: true, terminal: true, waits: null },
  { name: 'arrived', trains: [{ ...BASE, train: 16, state: 'arrived', heartbeat: null, cars: CARS.map((c) => ({ ...c, state: 'merged' })), manual: MANUAL, progress: progress('manual') }], waiting: [{ kind: 'manual', train: 16, car: null, what: 'step: 16:7.1 "run the migration"', since: AT }], badge: 'ARRIVED', ribbon: true, terminal: false, waits: '• **16:7.1** run the migration' },
  { name: 'idle', trains: [], waiting: [], badge: 'IDLE', ribbon: false, terminal: false, waits: null },
]

const LINKS = { deployment: 'shop', checkout: '/work/shop', issue: { url: 'https://github.com/acme/shop/issues/16', why: null }, guard: { url: 'https://github.com/orgs/acme/projects/7', why: null }, attach: 'tmux -L rt-trains-shop attach -t train-16', attach_why: null }
const HUB = { state: 'ready', url: 'http://127.0.0.1:8787/d/shop/', why: null, hub: 'http://127.0.0.1:8787/' }

function answers(w: World): Record<string, unknown> {
  const status = { deployment: { repo: 'acme/shop', deployment: 'shop', system_name: 'Shop', versions: { line: 'RT 0.7.42 · main 0.1.3 @4e2a6d3 · dispatcher 0.1.3 ✓ · 🚅 #16 0.1.3' } }, trains: w.trains, waiting: w.waiting, dispatch: [], sources: {} }
  return { status: { status, snapshot: { at: AT, repo: 'acme/shop', deployment: 'shop' } }, health: { findings: [], checked: [{ signal: 'dispatcher', ok: true }, { signal: 'test_cost', ok: null, applies: false }] } }
}

const PANE = { plugin: 'rational-trains', component: 'Pane', requestId: 'trains-dispatcher', props: { title: 'Train', isFocused: false, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } } as const

const BY_SCRIPT: [string, (w: World) => unknown][] = [
  ['release-check.mjs', (w) => w.release ?? null],
  ['star-source.mjs', (w) => w.star ?? null],
  ['train-links.mjs', () => LINKS],
  ['ui-settings.mjs', (w) => ({ status_line: 'auto', notifications: w.name === 'idle' ? 'off' : 'important' })],
]

function outOf(argv: readonly string[], w: World): unknown {
  const by = BY_SCRIPT.find(([script]) => argv.some((a) => a.endsWith(script)))
  if (by) return by[1](w)
  return argv.includes('--deployment') ? HUB : argv.includes('--band') ? null : []
}

async function open($: Engine, on: On, w: World, cols: number) {
  const clock = mock.clock(on, { now: Date.parse(AT) + 60_000 })
  const runs: string[][] = []
  const said = answers(w)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: [{ id: 'trains-dispatcher', title: 'Train', isShown: true, isFocused: false, isPlaced: true }] }))
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:rational-trains:trains' } }))
  on('mcp.call', (_, e) => {
    const data = said[e.tool]
    return { value: data == null ? { isError: true, content: [{ type: 'text', text: `no ${e.tool} here` }] } : { isError: false, content: [{ type: 'text', text: JSON.stringify(data) }] } }
  })
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    const out = outOf(e.argv, w)
    return { value: { exitCode: 0, stdout: `${JSON.stringify(out)}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: cols } })
  await clock.settle()
  return { ui, runs, clock }
}

for (const w of WORLDS) {
  for (const cols of [40, 100]) {
    // protects: #1647 the pane's tree in each state and width: title and badge, the ribbon, the ways in, the terminal, what waits, health, #1651's notifications switch, freshness, versions; no aligning spaces, no ? for a stage
    test(`#1647 the train pane draws ${w.name} at ${cols} columns`, async ($, on) => {
      const { ui } = await open($, on, w, cols)
      const texts = (await ui.findAll({ type: 'Text' })).map((t) => t.text ?? '')
      expect(texts).toContain(` ${w.badge} `)
      if (w.name === 'running') expect((await ui.find({ type: 'Text', text: ' RUNNING ' }))?.props.backgroundColor).toBe('success')
      const all = await ui.findAll({ type: 'Svg' })
      const svgs = all.filter((s) => !String(s.props.alt).startsWith('Cars '))
      expect(svgs.length).toBe(w.ribbon ? 1 : 0)
      expect(all.length - svgs.length).toBe(w.trains.length ? 1 : 0)
      for (const s of svgs) {
        expect(s.props).toMatchObject({ isInteractive: true, height: cols >= 56 ? 40 : 12 })
        expect(String(s.props.source)).toContain('<title>cars: 1 of 3 done (1/3)')
        expect(String(s.props.source).includes('<text')).toBe(cols >= 56)
      }
      const links = (await ui.findAll({ type: 'Link' })).map((l) => [l.props.label, l.props.href]).filter(([label]) => !/^(#|→)/.test(String(label)))
      const factory = ['Factory Center ↗', 'http://localhost:8787/d/shop/']
      expect(links).toEqual(w.trains.length ? [factory, [`Train #${w.trains[0]?.train} ↗`, LINKS.issue.url], ['Train Guard ↗', LINKS.guard.url], factory] : [factory])
      const code = await ui.find({ type: 'Code' })
      expect(code?.props.source ?? null).toBe(w.terminal ? LINKS.attach : null)
      expect(texts.includes('Waits for you')).toBe(w.waits != null)
      if (w.waits) expect((await ui.findAll({ type: 'Markdown' })).map((m) => m.props.text)).toEqual([...(w.next ? [w.next] : []), w.waits])
      expect(texts.some((t) => t.startsWith('✓ all quiet · checked dispatcher'))).toBe(true)
      expect(texts).toContain("➖ not this deployment's: test_cost")
      expect(texts.some((t) => /^read \d\d:\d\d:\d\d · \d+ s ago$/.test(t))).toBe(true)
      expect(texts).toContain('RT 0.7.42 · main 0.1.3 @4e2a6d3 · dispatcher 0.1.3 ✓ · 🚅 #16 0.1.3')
      const bell = (await ui.findAll({ type: 'Button' })).filter((b) => ['important', 'all', 'off'].includes(String(b.props.label)))
      expect(bell.map((b) => [b.props.label, b.props.variant])).toEqual(['important', 'all', 'off'].map((l) => [l, l === (w.name === 'idle' ? 'off' : 'important') ? 'primary' : 'secondary']))
      expect(texts).toContain(w.name === 'idle' ? '🔕 Notifications:' : '🔔 Notifications:')
      const words = [...texts, ...(await ui.findAll({ type: 'Markdown' })).map((m) => String(m.props.text)), ...svgs.map((s) => String(s.props.alt))]
      for (const t of words) {
        expect(t.trim().includes('  ')).toBe(false)
        expect(t.includes('?')).toBe(false)
      }
      await ui.unmount()
    })
  }
}

// protects: #1650 on the engine's kit: a restarted process draws the line before any MCP read, reopens the remembered pane, and a pane placed again after ten minutes reads within one draw
test('#1650 the pane reopens after a restart and reads at once when placed again', { timeoutMs: 90_000 }, async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse(AT) + 60_000 })
  mock.store(on, { 'pane:/work/shop': { tab: 'train' } })
  const said = answers(WORLDS[0] as World)
  const order: string[] = []
  const opened: string[] = []
  let placed = true
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.cwd', () => ({ value: '/work/shop' }))
  on('ui.status', () => (order.push('line'), { value: undefined }))
  on('ui.open', (_, e) => (opened.push(e.id), { value: { isPlaced: true } }))
  on('ui.panes', () => ({ value: opened.length ? [{ id: 'trains-dispatcher', title: 'Train', isShown: placed, isFocused: false, isPlaced: placed }] : [] }))
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:rational-trains:trains' } }))
  on('mcp.call', (_, e) => (order.push(e.tool), { value: { isError: false, content: [{ type: 'text', text: JSON.stringify(said[e.tool] ?? {}) }] } }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '[]\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  await clock.settle()
  expect(opened).toEqual(['trains-dispatcher'])
  expect(order[0]).toBe('line')
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: 100 } })
  await clock.settle()
  placed = false
  await clock.advance(10 * 60_000)
  const reads = order.filter((t) => t === 'status').length
  placed = true
  await ui.redraw()
  await clock.settle()
  expect(order.filter((t) => t === 'status').length).toBe(reads + 1)
  await ui.unmount()
})

const NEWER = { state: 'newer', running: '0.7.41', latest: '0.7.42', summary: 'The train pane draws in Desktop, and 9 more changes', whatsNew: 'https://github.com/acme/rt/blob/v0.7.42/CHANGELOG.md', update: 'claude plugin marketplace update rational-delivery && claude plugin update rational-trains@rational-delivery', pinned: null }

// protects: #1653 on the engine's kit: a newer release is a framed block under health, above the switch and the versions line, with What's new and the update command; none without one
test('#1653 the pane says a new release above the versions line', async ($, on) => {
  const { ui } = await open($, on, { ...(WORLDS[0] as World), release: NEWER }, 100)
  const texts = (await ui.findAll({ type: 'Text' })).map((t) => t.text ?? '')
  const want = ['⬆ Rational Trains 0.7.42 is available · you run 0.7.41', 'The train pane draws in Desktop, and 9 more changes', 'Trains keep running; update between trains', 'then restart Claude']
  for (const w of want) expect(texts).toContain(w)
  expect(texts.indexOf(want[0] as string)).toBeGreaterThan(texts.findIndex((t) => t.startsWith('✓ all quiet')))
  expect(texts.indexOf(want[0] as string)).toBeLessThan(texts.indexOf('🔔 Notifications:'))
  expect((await ui.findAll({ type: 'Link' })).map((l) => l.props.label)).toContain("What's new ↗")
  expect((await ui.findAll({ type: 'Code' })).map((c) => c.props.source)).toContain(NEWER.update)
  await ui.unmount()
})

const UNSTARRED = { state: 'none', error: null, repo: 'omicron-soft/rational-trains', url: 'https://github.com/omicron-soft/rational-trains', ms: 1, read_at: AT, gh: true }
const textsIn = async (ui: Awaited<ReturnType<typeof open>>['ui']) => (await ui.findAll({ type: 'Text' })).map((t) => t.text ?? '')

// protects: #1654 on the engine's kit: the star centred above the terminal, no frame; a press runs the one PUT through $.process, thanks, then the block is gone
test('#1654 the pane asks for a star above the terminal, and a press stars once', async ($, on) => {
  const { ui, runs, clock } = await open($, on, { ...(WORLDS[0] as World), star: UNSTARRED }, 100)
  const texts = await textsIn(ui)
  expect(texts.indexOf('everything runs without it, though')).toBeGreaterThan(-1)
  expect(texts.indexOf('everything runs without it, though')).toBeLessThan(texts.indexOf('Watch the conductor in a terminal'))
  expect(texts).toContain('leave with Ctrl+b, then d · or run: tw')
  const button = await ui.find({ type: 'Button', key: 'star-press' })
  expect([button?.props.label, button?.props.variant]).toEqual(['⭐ Star Rational Trains on GitHub', 'secondary'])
  expect(runs.some((r) => r[0] === 'gh')).toBe(false)
  await ui.press({ key: 'star-press' })
  await clock.settle()
  expect(runs.filter((r) => r[0] === 'gh')).toEqual([['gh', 'api', '-X', 'PUT', 'user/starred/omicron-soft/rational-trains']])
  expect(await textsIn(ui)).toContain('⭐ Thank you!')
  await clock.advance(5_000)
  await clock.settle()
  const after = await textsIn(ui)
  expect(after.includes('⭐ Thank you!') || after.includes('everything runs without it, though')).toBe(false)
  await ui.unmount()
})

// protects: #1654 on the engine's kit: without gh the star is a link to the repository
test('#1654 without gh the star is a link to the repository', async ($, on) => {
  const { ui } = await open($, on, { ...(WORLDS[0] as World), star: { ...UNSTARRED, state: 'unknown', error: 'spawn gh ENOENT', gh: false } }, 100)
  expect((await ui.findAll({ type: 'Link' })).map((l) => [l.props.label, l.props.href])).toContainEqual(['⭐ Star Rational Trains on GitHub', 'https://github.com/omicron-soft/rational-trains'])
  await ui.unmount()
})

// protects: #1654 on the engine's kit: a private repository draws no star
test('#1654 a private repository draws no star', async ($, on) => {
  const { ui } = await open($, on, { ...(WORLDS[0] as World), star: { ...UNSTARRED, state: 'private' } }, 100)
  expect(await textsIn(ui)).not.toContain('everything runs without it, though')
  await ui.unmount()
})
