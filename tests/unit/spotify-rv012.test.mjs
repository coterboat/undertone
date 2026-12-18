// Codex RV-012: a DJ takeover over your pick; a song ending with nothing after it; Stop racing a song-end
// poll; a slow, outdated playlist reply overwriting a newer one
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSpotify } from '../../bridge/spotify.mjs'

const u = (k, c) => 'spotify:' + k + ':' + c.repeat(22)
const A = u('playlist', 'a'), B = u('playlist', 'b'), M = u('album', 'm'), S = u('track', 's')

function rig() {
  let tick
  const plays = []
  const state = { ok: true, running: true, state: 'playing', uri: u('track', 'o'), context: A, position: 30, duration: 200 }
  const driver = { state: async () => ({ ...state }), play: async (x) => (plays.push(x), { ok: true }), pause: async () => ({ ok: true }) }
  const s = createSpotify({ driver, timers: { setInterval: (f) => ((tick = f), 1), clearInterval: () => { tick = null } } })
  return { s, plays, state, driver, tick: () => tick && tick(), hasTimer: () => !!tick }
}

test('F1: a DJ takeover leaves your pick alone too; Play is still yours to take it back', async () => {
  const r = rig()
  await r.s.play(A)
  Object.assign(r.state, { context: M, uri: u('track', 'm') })
  const t = await r.s.play(B, { at: 'now', auto: true })
  assert.equal(t.yours, true)
  assert.deepEqual(r.plays, [A])
  await r.s.play(B) // you pressed Play
  assert.deepEqual(r.plays, [A, B])
})

test('F2: a song you asked for that ends with nothing after it still brings the playlist back', async () => {
  const r = rig()
  await r.s.play(A)
  await r.s.play(S)
  Object.assign(r.state, { uri: S, context: '', position: 10 })
  await r.tick()
  Object.assign(r.state, { state: 'paused', position: 0 })
  await r.tick()
  assert.deepEqual(r.plays, [A, S, A])
})

test('F2: pausing a song you asked for mid-way is just a pause', async () => {
  const r = rig()
  await r.s.play(A)
  await r.s.play(S)
  Object.assign(r.state, { uri: S, context: '', position: 10 })
  await r.tick()
  Object.assign(r.state, { state: 'paused', position: 80 })
  await r.tick()
  assert.deepEqual(r.plays, [A, S])
})

test('F3: Stop while a song-end poll is still asking Spotify: nothing plays after', async () => {
  const r = rig()
  await r.s.play(A)
  await r.s.play(B, { at: 'end' })
  let answer
  r.driver.state = () => new Promise((f) => (answer = f))
  const poll = r.tick()
  for (let i = 0; i < 5 && !answer; i++) await Promise.resolve()
  r.driver.state = async () => ({ ...r.state })
  await r.s.pause()
  answer({ ...r.state, position: 199.5 })
  await poll
  assert.deepEqual(r.plays, [A])
})

test('F4: a slow reply for an older playlist does not replace the newer one as undertone\'s', async () => {
  const r = rig()
  let late
  r.driver.play = (x) => (r.plays.push(x), x === A ? new Promise((f) => (late = f)) : Promise.resolve({ ok: true }))
  const a = r.s.play(A)
  for (let i = 0; i < 5 && !late; i++) await Promise.resolve()
  await r.s.pause()
  await r.s.play(B)
  late({ ok: true })
  await a
  Object.assign(r.state, { context: B })
  assert.equal((await r.s.status()).yours, false, 'B is undertone\'s, not your pick')
})
