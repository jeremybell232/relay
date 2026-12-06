// Where this folder's snaps go: its own canvas, or a relay cloud project.
export type SnapTarget = { kind: 'local' } | { kind: 'cloud'; projectId: string; name: string; url: string }

export type SimStatus = {
  project: boolean
  target: SnapTarget
  booted: { name: string; udid: string }[]
  relay: number | null
  canvas: string | null
  pages: { id: string; name: string }[]
  activePage: string | null
}
export type CloudProjects = {
  signedIn: boolean
  projects: { id: string; name: string; team: string }[]
  notes: string[]
}
export type LastSnap = { text: string; isError: boolean }

declare module 'claude-code' {
  interface PluginState {
    'relay-sim': {
      status: Shaped<SimStatus | null>
      projects: Shaped<CloudProjects | null>
      page: string
      pending: number
      full: boolean
      last: Shaped<LastSnap | null>
    }
  }
}
