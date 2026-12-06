import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'relay-sim',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

// Lets the hooks' background work (the first poll, a snap) finish.
const settle = () => new Promise(r => (globalThis as any).setTimeout(r, 50))

const SCRIPT = '/home/me/.claude/skills/snap-simulator/relay.mjs'
// The folder's link to a cloud project, as `sim-target` sets it.
let linked: string | null = null
const fades: unknown[] = []
const CLOUD = { id: 'c1', name: 'Test project', team: 'Test Team' }
const status = (booted: string[], project = true) => ({
  project,
  target: linked ? { kind: 'cloud', projectId: linked, name: CLOUD.name, url: `https://relay.example/p/${linked}` } : { kind: 'local' },
  booted: booted.map((name, i) => ({ name, udid: `U${i}` })),
  relay: project ? 4400 : null,
  canvas: linked ? `https://relay.example/p/${linked}` : 'http://localhost:4400/',
  pages: [
    { id: 'p1', name: 'Page 1' },
    { id: 'p2', name: 'Flows' },
  ],
  activePage: 'p2',
})

// Stands in for the host: the shell finding relay's script, and the script itself.
function host(on: any, booted: string[], runs: string[][], project = true) {
  linked = null
  on('session.cwd', () => ({ value: '/proj' }))
  // A timer fires when its dispatch answers: these never answer, so none fire.
  on('clock.every', () => new Promise(() => {}))
  on('clock.now', () => ({ value: 0 }))
  on('clock.after', (_: unknown, e: unknown) => {
    fades.push(e) // the check's fade, recorded
    return new Promise(() => {})
  })
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    runs.push([...e.argv])
    const ok = (out: unknown) => ({ value: { exitCode: 0, stdout: typeof out === 'string' ? out : JSON.stringify(out), stderr: '' } })
    if (e.argv[0] === 'sh') return ok(`${SCRIPT}\n`)
    if (e.argv[2] === 'sim-status') return ok(status(booted, project))
    if (e.argv[2] === 'sim-projects') return ok({ signedIn: true, projects: [CLOUD], notes: [] })
    if (e.argv[2] === 'sim-target') {
      linked = e.argv[3] === 'local' ? null : e.argv[3]!
      return ok({ ok: true, target: status([]).target, notes: [] })
    }
    if (e.argv[2] === 'sim') {
      const at = e.argv.indexOf('--page')
      return ok({ ok: true, id: 'x1', device: 'iPhone 17', page: at > 0 ? e.argv[at + 1] : null, notes: [] })
    }
    return { value: { exitCode: 1, stdout: '', stderr: 'unexpected' } }
  })
}

test('with a simulator running, Snap puts it on the picked page', async ($, on) => {
  const runs: string[][] = []
  host(on, ['iPhone 17'], runs)
  await $.session.start({ cwd: '/proj', surface: 'desktop', isInteractive: true })
  await settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ key: 'snap' })).toBeDefined()
    expect(await ui.find({ key: 'page' })).toBeDefined()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.select({ key: 'page', value: 'p2' })
  await ui.press({ key: 'snap' })
  await settle()
  const snapRun = runs.find(a => a[2] === 'sim')
  expect(snapRun).toEqual(['node', SCRIPT, 'sim', '--page', 'p2', '--dir', '/proj'])
  expect((await ui.find({ type: 'Text', text: /Snapped/ }))?.text).toBe('✓ Snapped')
  expect(fades.length).toBeGreaterThan(0)
  expect((await ui.find({ key: 'snap' }))?.text).toBe('Snap')
  await ui.unmount()
})

test('with no simulator running, the band shows nothing', async ($, on) => {
  host(on, [], [])
  await $.session.start({ cwd: '/proj', surface: 'desktop', isInteractive: true })
  await settle()

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ key: 'snap' })).toBeUndefined()
  await ui.unmount()
})

test('in a folder that has never used relay, the band shows nothing', async ($, on) => {
  host(on, ['iPhone 17'], [], false)
  await $.session.start({ cwd: '/proj', surface: 'desktop', isInteractive: true })
  await settle()

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ key: 'snap' })).toBeUndefined()
  await ui.unmount()
})

test('picking a cloud project points snaps and the canvas link at it', async ($, on) => {
  const runs: string[][] = []
  host(on, ['iPhone 17'], runs)
  await $.session.start({ cwd: '/proj', surface: 'desktop', isInteractive: true })
  await settle()

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Link' }))?.props?.href).toBe('http://localhost:4400/')
  await ui.select({ key: 'project', value: 'c1' })
  await settle()
  expect(runs.find(a => a[2] === 'sim-target')).toEqual(['node', SCRIPT, 'sim-target', 'c1', '--dir', '/proj'])
  expect((await ui.find({ type: 'Link' }))?.props?.href).toBe('https://relay.example/p/c1')

  await ui.press({ key: 'snap' })
  await settle()
  expect((await ui.find({ type: 'Text', text: /Snapped/ }))?.text).toBe('✓ Snapped')
  expect(fades.length).toBeGreaterThan(0)
  expect((await ui.find({ key: 'snap' }))?.text).toBe('Snap')
  await ui.unmount()
})

test('the page list is only real pages, starting on the one open on the canvas', async ($, on) => {
  const runs: string[][] = []
  host(on, ['iPhone 17'], runs)
  await $.session.start({ cwd: '/proj', surface: 'desktop', isInteractive: true })
  await settle()

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const pages = await ui.find({ key: 'page' })
  expect((pages?.props as any).options.map((o: any) => o.label)).toEqual(['Page 1', 'Flows'])
  expect((pages?.props as any).value).toBe('p2')
  await ui.press({ key: 'snap' })
  await settle()
  expect(runs.find(a => a[2] === 'sim')).toEqual(['node', SCRIPT, 'sim', '--page', 'p2', '--dir', '/proj'])
  await ui.unmount()
})

test('Full page snaps the whole scrolled screen', async ($, on) => {
  const runs: string[][] = []
  host(on, ['iPhone 17'], runs)
  await $.session.start({ cwd: '/proj', surface: 'desktop', isInteractive: true })
  await settle()

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(((await ui.find({ key: 'size' }))?.props as any).value).toBe('screen')
  await ui.select({ key: 'size', value: 'full' })
  await ui.press({ key: 'snap' })
  await settle()
  expect(runs.find(a => a[2] === 'sim')).toEqual(['node', SCRIPT, 'sim', '--full', '--page', 'p2', '--dir', '/proj'])
  await ui.unmount()
})
