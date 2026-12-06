import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { CloudProjects, LastSnap, SimStatus } from '../types'

// A band above the prompt for apps that aren't web pages (Flutter, SwiftUI, React
// Native): while an iOS Simulator is running, Snap puts its screen on a relay canvas:
// this folder's own, or a relay cloud project picked in the band, on the page picked
// beside it. The work is relay's own snap-simulator skill script (`relay.mjs sim`), so
// the band and /snap-simulator snap the same way.

const status = atom({ plugin: 'relay-sim', key: 'status' } as const, null, { shape: 'status-4' })
const projects = atom({ plugin: 'relay-sim', key: 'projects' } as const, null, { shape: 'projects-1' })
const page = atom({ plugin: 'relay-sim', key: 'page' } as const, '')
const pending = atom({ plugin: 'relay-sim', key: 'pending' } as const, 0)
const full = atom({ plugin: 'relay-sim', key: 'full' } as const, false)
const last = atom({ plugin: 'relay-sim', key: 'last' } as const, null, { shape: 'last-1' })

const LOCAL = 'local'
const POLL_MS = 5000
const PROJECTS_MS = 60_000

// relay's script: linked into ~/.claude/skills while developing relay, or in the
// installed plugin's cache.
const FIND_SCRIPT = [
  'for f in "$HOME/.claude/skills/snap-simulator/relay.mjs" "$HOME"/.claude/plugins/cache/*/relay/*/skills/relay-on/relay.mjs; do',
  '  [ -f "$f" ] && { echo "$f"; exit 0; }',
  'done; exit 1',
].join('\n')

let script: string | null = null // where relay's script is; found once

async function findScript($: EngineInterface) {
  if (script) return script
  const found = await $.process.run(['sh', '-c', FIND_SCRIPT], { timeoutMs: 5000 }).catch(() => null)
  script = found?.exitCode === 0 ? found.stdout.trim() : null
  return script
}

async function relay($: EngineInterface, args: string[], timeoutMs: number) {
  const file = await findScript($)
  const cwd = await $.session.cwd()
  if (!file) throw new Error('relay isn\'t installed (no snap-simulator skill found)')
  const ran = await $.process.run(['node', file, ...args, '--dir', cwd], { cwd, timeoutMs })
  try {
    return JSON.parse(ran.stdout)
  } catch {
    throw new Error((ran.stderr || ran.stdout || `relay exited with ${ran.exitCode}`).trim().split('\n')[0])
  }
}

async function poll($: EngineInterface) {
  const next: SimStatus | null = await relay($, ['sim-status'], 15000).catch(() => null)
  if (!next) return
  const before = await read($, status)
  if (JSON.stringify(before) !== JSON.stringify(next)) await update($, status, () => next)
}

async function pollProjects($: EngineInterface) {
  const next: CloudProjects | null = await relay($, ['sim-projects'], 20000).catch(() => null)
  if (!next) return
  const keep: CloudProjects = { signedIn: next.signedIn, projects: next.projects, notes: next.notes }
  const before = await read($, projects)
  if (JSON.stringify(before) !== JSON.stringify(keep)) await update($, projects, () => keep)
}

// Where snaps go: a cloud project's id, or LOCAL for this folder's own canvas.
async function chooseTarget($: EngineInterface, value: string) {
  try {
    const out = await relay($, ['sim-target', value], 20000)
    await update($, last, () => (out.ok ? null : { text: out.notes?.[0] ?? 'Couldn\'t change the project', isError: true }))
  } catch (err) {
    await update($, last, () => ({ text: String((err as Error)?.message ?? err), isError: true }))
  }
  await update($, page, () => '') // the old project's pages aren't this one's
  await poll($)
}

// The page snaps land on: the one picked, else the one open on the canvas, else the first.
function pageFor(s: SimStatus | null, picked: string) {
  const ids = s?.pages.map(p => p.id) ?? []
  if (ids.includes(picked)) return picked
  if (s?.activePage && ids.includes(s.activePage)) return s.activePage
  return ids[0] ?? ''
}

async function snap($: EngineInterface) {
  await update($, pending, n => n + 1)
  let result: LastSnap
  try {
    const want = pageFor(await read($, status), await read($, page))
    const whole = await read($, full) // the whole scrolled screen, stitched
    const out = await relay($, ['sim', ...(whole ? ['--full'] : []), ...(want ? ['--page', want] : [])], 180_000) // the first snap on a Mac builds relay's element reader
    if (out.ok) {
      result = { text: '✓ Snapped', isError: false }
    } else {
      result = { text: out.notes?.[0] ?? 'Couldn\'t snap the simulator', isError: true }
    }
  } catch (err) {
    result = { text: String((err as Error)?.message ?? err), isError: true }
  }
  await update($, last, () => result)
  await update($, pending, n => Math.max(0, n - 1))
  // The check fades after a moment; an error stays until the next snap.
  if (!result.isError) $.clock.after(3000, () => void update($, last, now => (now === result || now?.text === result.text ? null : now)))
  await poll($) // relay may have just started; pick up its pages
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    void poll($)
    void pollProjects($)
    $.clock.every(POLL_MS, () => void poll($))
    $.clock.every(PROJECTS_MS, () => void pollProjects($))
    return started
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const s = await read($, status)
    // Only in a folder that uses relay, and while a simulator is running.
    if (e.props.hasSurvey || !s || !(s.project || s.relay !== null) || s.booted.length === 0) return next(e)

    const { Box, Button, Link, Select, Text } = $.ui.resolve(e)
    const busy = await read($, pending)
    const done = await read($, last)
    const picked = await read($, page)
    const whole = await read($, full)
    const cloud = await read($, projects)

    // Where snaps go: this folder's canvas ("Local"), or one of the cloud projects.
    const targets = [{ value: LOCAL, label: 'Local' }, ...(cloud?.projects ?? []).map(p => ({ value: p.id, label: p.name }))]
    const target = s.target.kind === 'cloud' ? s.target.projectId : LOCAL
    if (!targets.some(t => t.value === target) && s.target.kind === 'cloud') targets.push({ value: target, label: s.target.name })

    const pages = s.pages.map(p => ({ value: p.id, label: p.name }))
    const pageValue = pageFor(s, picked)

    return (
      <Box flexDirection="row" alignItems="center" gap={1} paddingLeft="sm" paddingRight="sm" width="100%">
        <Text bold>relay</Text>
        {targets.length > 1 && <Select key="project" options={targets} value={target} onSelect={v => void chooseTarget($, v)} />}
        {s.pages.length > 0 && <Select key="page" options={pages} value={pageValue} onSelect={v => void update($, page, () => v)} />}
        <Select
          key="size"
          options={[{ value: 'screen', label: 'Screen' }, { value: 'full', label: 'Full page' }]}
          value={whole ? 'full' : 'screen'}
          onSelect={v => void update($, full, () => v === 'full')}
        />
        {/* Pushes the status, Snap and the canvas link to the far right. */}
        <Box flexGrow={1} />
        {s.booted.length > 1 && <Text dimColor>{s.booted.length} simulators running</Text>}
        {done && !busy && (done.isError ? <Text color="red">{done.text}</Text> : <Text dimColor>{done.text}</Text>)}
        <Button key="snap" label={busy > 1 ? `Snap (${busy})` : busy ? 'Snapping…' : 'Snap'} onPress={() => void snap($)} />
        {s.canvas && <Link href={s.canvas} label="Canvas ↗" />}
      </Box>
    )
  })
}
