import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

type Mark = { glyph: string, tip: string }
type Band = { deployment: string, checkout: string, train: number, title: string, version: string | null, where: string, badge: { text: string, color: string }, marks: Mark[], tip: string, stale: boolean }
type Link = { state: string, url: string | null, why: string | null, hub: string | null }

const HEAD = { deployment: 'shop', checkout: '/work/shop', train: 16, title: '🚅 #16 Analysers On', version: '0.1.3', tip: 'acme/shop · cars 7/16 merged · reviews 2 real / 1 false · tests 7/7 passed · cost $1.39', stale: false }
const RUNNING: Band = { ...HEAD, where: '7/16', badge: { text: 'RUNNING', color: 'success' }, marks: [] }
const WAITS: Band = { ...HEAD, train: 22, title: '🚅 #22 Second Hand', where: 'waits for your go', badge: { text: 'WAITS FOR YOU', color: 'warning' }, marks: [{ glyph: '👉', tip: 'Waits for you: tick the go boxes on #22' }] }
const BLOCKED: Band = { ...HEAD, train: 22, title: '🚅 #22 Second Hand', where: 'window at 22:10', badge: { text: 'READY · BLOCKED', color: 'warning' }, marks: [{ glyph: '⏳', tip: 'Waits: window at 22:10' }] }
const FAIL: Band = { ...HEAD, badge: { text: 'GATE FAIL', color: 'error' }, where: '7/16', marks: [{ glyph: '👉', tip: 'Waits for you: gate FAIL, car #15' }] }
const ARRIVED: Band = { ...HEAD, where: '3 manual', badge: { text: 'ARRIVED', color: 'merged' }, marks: [{ glyph: '🔨', tip: 'Manual steps: 3 manual: run the migration' }, { glyph: '⛔', tip: 'Holds a train: blocks #22' }] }
const LOCAL = 'http://localhost:8787/d/shop/'
const READY: Link = { state: 'ready', url: 'http://127.0.0.1:8787/d/shop/', why: null, hub: 'http://127.0.0.1:8787/' }
const NO_HUB: Link = { state: 'no-hub', url: null, why: 'no Factory Center hub runs on this machine', hub: null }

const BAND = { plugin: 'rational-trains', surface: 'desktop', component: 'AbovePrompt', props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 120, scroll: { offset: 0, bodyRows: 10 }, view: {} } } as const

async function start($: Engine, on: On, band: Band | null, links: Link[] = [READY]) {
  const clock = mock.clock(on)
  const runs: string[][] = []
  const opened: string[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('process.run', (_, e) => {
    runs.push([...e.argv])
    const said = e.argv.includes('--start') ? { started: true, code: null, why: null } : e.argv.includes('--band') ? band : e.argv.includes('--deployment') ? (links.length > 1 ? links.shift() : links[0]) : []
    return { value: { exitCode: 0, stdout: `${JSON.stringify(said)}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/work/shop', surface: 'desktop', isInteractive: true })
  await clock.settle()
  const ui = await $.ui.mount(BAND)
  return { clock, runs, opened, ui }
}

// protects: #1646 one row: the badge, the name with its version and its numbers' tooltip, the cars, no mark, Details opens the train pane
test('#1646 a riding train draws its badge, name, cars and the ways in', async ($, on) => {
  const { ui, opened } = await start($, on, RUNNING)
  expect((await ui.find({ type: 'Text', text: 'RUNNING' }))?.props.backgroundColor).toBe('success')
  expect((await ui.find({ type: 'Text', text: /Analysers On/ }))?.text).toBe('🚅 #16 Analysers On · v0.1.3')
  expect((await ui.find({ type: 'Text', text: /^· / }))?.text).toBe('· 7/16')
  const svgs = await ui.findAll({ type: 'Svg' })
  expect(svgs.map((s) => s.props.alt)).toEqual([RUNNING.tip])
  expect((await ui.find({ type: 'Link' }))?.props).toMatchObject({ href: LOCAL, label: 'Factory Center ↗' })
  expect((await ui.find({ key: 'details' }))?.props).toMatchObject({ label: 'Details', hotkey: 'p' })
  await ui.press({ key: 'details' })
  expect(opened).toEqual(['trains-dispatcher'])
  for (const text of await ui.findAll({ type: 'Text' })) expect(text.props.wrap).toBe('truncate-end')
  await ui.unmount()
})

// protects: #1646 each state's badge and its marks, each an interactive Svg with a <title> and its own size
for (const band of [WAITS, BLOCKED, FAIL, ARRIVED]) {
  test(`#1646 ${band.badge.text} draws its badge and marks`, async ($, on) => {
    const { ui } = await start($, on, band)
    expect((await ui.find({ type: 'Text', text: band.badge.text }))?.props.backgroundColor).toBe(band.badge.color)
    expect((await ui.find({ type: 'Text', text: band.where }))?.text).toBe(`· ${band.where}`)
    const marks = (await ui.findAll({ type: 'Svg' })).slice(1)
    expect(marks.map((m) => m.props.alt)).toEqual(band.marks.map((m) => m.tip))
    for (const [i, m] of marks.entries()) {
      expect(m.props).toMatchObject({ width: 22, height: 20, isInteractive: true })
      expect(String(m.props.source)).toContain(`<title>${band.marks[i]?.tip}</title>`)
    }
    await ui.unmount()
  })
}

// protects: #1646 no hub: a Start Factory Center button, never a dead link; its press starts the hub for the checkout, then links it
test('#1646 with no hub the band offers Start Factory Center, then the link', async ($, on) => {
  const { ui, runs, clock } = await start($, on, RUNNING, [NO_HUB, READY])
  expect(await ui.find({ type: 'Link' })).toBeUndefined()
  await ui.press({ key: 'start' })
  await clock.advance(3_000)
  expect(runs.find((argv) => argv.includes('--start'))?.slice(-2)).toEqual(['--start', '/work/shop'])
  expect((await ui.find({ type: 'Link' }))?.props.href).toBe(LOCAL)
  await ui.unmount()
})

// protects: #1646 a session outside the product, or a survey in the band, draws nothing of the plugin's
test('#1646 outside the product the band is the engine\'s alone', async ($, on) => {
  const { ui } = await start($, on, null)
  expect(await ui.keepsBeneath()).toBe(true)
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
  const survey = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true } })
  expect(await survey.keepsBeneath()).toBe(true)
  await survey.unmount()
})

// protects: #1646 a session in a terminal (a lane in tmux) draws the same row, its marks as plain glyphs, never a refused tree
test('#1646 the terminal draws the band too, marks as text', async ($, on) => {
  const { ui } = await start($, on, ARRIVED)
  const terminal = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await terminal.find({ type: 'Text', text: 'ARRIVED' }))?.text).toBe(' ARRIVED ')
  expect((await terminal.findAll({ type: 'Text', text: /^[🔨⛔]$/u })).map((t) => t.text)).toEqual(['🔨', '⛔'])
  await terminal.unmount()
  await ui.unmount()
})
