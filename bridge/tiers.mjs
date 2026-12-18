// Which sessions are subsessions. A director and any top-level session can dip the music when it calls
// you; a subsession (a lane, a director's helper) still plays its call, but the music doesn't move for it:
// with a director and five lanes, every lane's call ducking Spotify was noise.
//
// coter-kit's live files (~/.claude/coter-kit/live/<day>/<session>.json, hooks/live.js in coter-kit) carry
// each session's name and worktree. The name settles it when it says so ("JNM director: ...", "Lane OC:
// ..."); otherwise a session in a worktree is a subsession (lanes run in worktrees, directors in the main
// checkout). With no live file (coter-kit off), the lane's label says whether it's a worktree.

import fs from 'node:fs'
import path from 'node:path'

const REFRESH_MS = 30_000
const DAYS = 7

export function subByName(name) {
  const n = String(name || '')
  if (/\bdirector\b/i.test(n)) return false
  if (/\blanes?\b/i.test(n)) return true
  return null
}

// live: { name, worktree } from coter-kit, or null
export function isSubsession(lane, live) {
  const byName = live ? subByName(live.name) : null
  if (byName !== null) return byName
  if (live && typeof live.worktree === 'string') return live.worktree !== ''
  return String((lane && lane.label) || '').includes(' · ')
}

export function createTiers({ root, now = () => Date.now(), fsx = fs } = {}) {
  let map = new Map() // lane id (the session id's first 8 characters) -> { name, worktree }
  let readAt = -Infinity

  function refresh() {
    const next = new Map()
    let days = []
    try { days = fsx.readdirSync(root).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().slice(-DAYS) } catch { days = [] }
    for (const d of days) {
      let files = []
      try { files = fsx.readdirSync(path.join(root, d)).filter((f) => f.endsWith('.json')) } catch {}
      for (const f of files) {
        try {
          const j = JSON.parse(fsx.readFileSync(path.join(root, d, f), 'utf8'))
          const id = String(j.id || f.replace(/\.json$/, ''))
          const rec = { name: typeof j.name === 'string' ? j.name : '', worktree: typeof j.worktree === 'string' ? j.worktree : '' }
          next.set(id.slice(0, 8), rec)
          for (const old of Array.isArray(j.former_ids) ? j.former_ids : []) next.set(String(old).slice(0, 8), rec)
        } catch {}
      }
    }
    map = next
    readAt = now()
  }

  return {
    isSub(lane) {
      if (now() - readAt > REFRESH_MS) refresh()
      return isSubsession(lane, map.get(String((lane && lane.lane) || '')) || null)
    },
  }
}
