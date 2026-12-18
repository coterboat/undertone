// Click an alert, land in the session: undertone's lanes are named by the first 8 characters of a Claude Code
// session id, and the Claude desktop app keeps a record per session (claude-code-sessions/**/local_*.json)
// that names the CLI session it runs (cliSessionId) under its own id (local_...). Its claude:// link
// claude://code/continue?session=local_... opens that session in the app. Read only; nothing leaves this machine.
//
// createSessions({ root, fsx, now }) -> { find(lane) -> { local, title } | null, link(lane) -> url }

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const LOCAL = /^local_[A-Za-z0-9-]{1,64}$/
const LANE = /^[A-Za-z0-9-]{4,64}$/
const FRESH_MS = 30_000
const RECENT_MS = 3 * 24 * 3600_000

// Where the app keeps them: macOS, Windows, Linux
export function appRoot(platform = process.platform, env = process.env, home = os.homedir()) {
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Claude', 'claude-code-sessions')
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude-code-sessions')
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Claude', 'claude-code-sessions')
}

export function createSessions({ root = appRoot(), fsx = fs, now = () => Date.now() } = {}) {
  let index = new Map() // lane (8 chars) -> { local, title, at }
  let built = 0

  function files(dir, depth = 0, out = []) {
    let list = []
    try { list = fsx.readdirSync(dir, { withFileTypes: true }) } catch { return out }
    for (const d of list) {
      const p = path.join(dir, d.name)
      if (d.isDirectory() && depth < 3) files(p, depth + 1, out)
      else if (d.isFile() && /^local_.*\.json$/.test(d.name)) out.push(p)
    }
    return out
  }

  function build() {
    const next = new Map()
    for (const f of files(root)) {
      // Only sessions touched lately (the app keeps hundreds): reading them all would stall the bridge
      try { if (now() - fsx.statSync(f).mtimeMs > RECENT_MS) continue } catch { continue }
      let j
      try { j = JSON.parse(fsx.readFileSync(f, 'utf8')) } catch { continue }
      if (!j || !LOCAL.test(j.sessionId || '') || j.isArchived) continue
      const at = Number(j.lastActivityAt) || 0
      // A session's CLI id can change under it (a worktree, a compaction): every id it has run as finds it
      const ids = [j.cliSessionId, j.lastAssistantCliSessionId, j.enteredWorktree && j.enteredWorktree.cliSessionId]
      for (const id of ids) {
        if (typeof id !== 'string' || id.length < 8) continue
        const lane = id.slice(0, 8)
        const had = next.get(lane)
        if (!had || had.at < at) next.set(lane, { local: j.sessionId, title: String(j.title || '').slice(0, 80), at })
      }
    }
    index = next
    built = now()
  }

  function find(lane) {
    lane = String(lane || '').slice(0, 8)
    if (!LANE.test(lane)) return null
    if (!index.has(lane) && now() - built > FRESH_MS) build() // a session started since the last look
    else if (!built) build()
    const hit = index.get(lane)
    return hit ? { local: hit.local, title: hit.title } : null
  }

  // The session's own link, or the app's "Sessions waiting for you" when undertone can't tell which
  const link = (lane) => {
    const hit = find(lane)
    return hit ? 'claude://code/continue?session=' + hit.local : 'claude://code/needs-input'
  }

  return { find, link }
}
