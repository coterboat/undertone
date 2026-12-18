// Codex RV-010: your pick made while a mood change waits; a mood change during a song still being sent;
// a cleared playlist set brought back by a stale page; playlists reported saved when the disk refused them
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { createSpotify } from '../../bridge/spotify.mjs'

const u = (k, c) => 'spotify:' + k + ':' + c.repeat(22)
const A = u('playlist', 'a'), B = u('playlist', 'b'), S = u('track', 's')

function rig() {
  let tick
  let finish
  const plays = []
  const state = { ok: true, running: true, state: 'playing', uri: u('track', 'o'), context: A, position: 30, duration: 200 }
  const driver = { state: async () => ({ ...state }), play: async (x) => { plays.push(x); if (x === S && r.hold) await new Promise((f) => (finish = f)); return { ok: true } } }
  const s = createSpotify({ driver, timers: { setInterval: (f) => ((tick = f), 1), clearInterval() {} } })
  const r = { s, plays, state, hold: false, tick: () => tick && tick(), finish: () => finish() }
  return r
}

test('F1: you pick an album while a mood change waits: your pick stays, the change is dropped', async () => {
  const r = rig()
  await r.s.play(A)
  await r.s.play(B, { at: 'end' })
  Object.assign(r.state, { context: u('album', 'm'), uri: u('track', 'm'), position: 1 })
  await r.tick()
  assert.deepEqual(r.plays, [A])
  assert.equal(r.s.health().queued, null)
})

test('F2: a mood change arriving while your song is still being sent waits for the song to end', async () => {
  const r = rig()
  await r.s.play(A)
  r.hold = true
  const pending = r.s.play(S)
  for (let i = 0; i < 10; i++) await Promise.resolve()
  await r.s.play(B, { at: 'end' })
  r.finish()
  await pending
  Object.assign(r.state, { context: '', uri: S, position: 1 })
  await r.tick()
  assert.deepEqual(r.plays, [A, S], 'the song is not cut')
  Object.assign(r.state, { uri: u('track', 'n'), position: 1 })
  await r.tick()
  assert.deepEqual(r.plays, [A, S, B], 'then the new mood')
})

test('F3: a playlist set you cleared on the bridge is not brought back by a page with old ones', async () => {
  const h = fs.readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8')
  const posts = []
  const c = vm.createContext({
    SPOT: { lists: { lofi: A } }, save() {}, qs: () => ({ hidden: true }), renderSpotRows() {},
    spot: async (b) => (posts.push(b), { ok: true }), spotSay() {},
    fetch: async () => ({ json: async () => ({ ok: true, lists: {} }) }),
  })
  vm.runInContext(h.slice(h.indexOf('const spotSaveLists ='), h.indexOf('function renderSpotRows()')), c)
  await vm.runInContext('spotLoadLists()', c)
  assert.deepEqual(posts, [])
  assert.deepEqual({ ...c.SPOT.lists }, {})
})
