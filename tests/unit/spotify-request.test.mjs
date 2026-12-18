// A song asked for (a single track, from a session or a voice call) plays once, then the music goes back
// to the playlist undertone was playing, not to Spotify's autoplay radio of that song
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSpotify } from '../../bridge/spotify.mjs'

const LIST = 'spotify:playlist:3DIjw8eboATMgRN2RC6mz6'
const SONG = 'spotify:track:0s1nGaLTeCvTl3if7sllIG'

function fakeDevice() {
  const d = { uri: 'spotify:track:aaaaaaaaaaaaaaaaaaaaaa', context: LIST, position: 30, duration: 200, plays: [], lag: 0 }
  d.driver = {
    name: 'connect', pollMs: 2000,
    state: async () => ({ ok: true, running: true, state: 'playing', volume: 80, uri: d.uri, context: d.context, position: d.position, duration: d.duration }),
    play: async (u) => {
      d.plays.push(u)
      // Spotify's own state catches up a poll or two late
      d.pending = u
      return { ok: true }
    },
  }
  d.settle = () => {
    if (!d.pending) return
    const u = d.pending
    d.pending = null
    if (u.startsWith('spotify:track:')) { d.uri = u; d.context = '' } else { d.uri = 'spotify:track:bbbbbbbbbbbbbbbbbbbbbb'; d.context = u }
    d.position = 0
  }
  return d
}

test('a single track asked for plays, and when it ends the music goes back to the playlist undertone played', async () => {
  const d = fakeDevice()
  let tick
  let t = 0
  const s = createSpotify({ driver: d.driver, now: () => t, timers: { setInterval: (f) => ((tick = f), 1), clearInterval() {}, setTimeout: () => 1, clearTimeout() {} } })
  await s.play(LIST)
  d.settle()
  await s.play(SONG)
  assert.equal(s.health().queued, LIST, 'the playlist waits behind the song')
  // A poll before Spotify reports the song: the old track still shows, and that is not the song ending
  t += 2000
  await tick()
  assert.deepEqual(d.plays, [LIST, SONG])
  d.settle()
  for (let pos = 2; pos < 170; pos += 2) { d.position = pos; t += 2000; await tick() }
  assert.deepEqual(d.plays, [LIST, SONG], 'nothing while the song plays')
  // Spotify's autoplay moves on to a song of its own
  d.uri = 'spotify:track:cccccccccccccccccccccc'
  d.context = 'spotify:station:track:0s1nGaLTeCvTl3if7sllIG'
  d.position = 1
  t += 2000
  await tick()
  assert.deepEqual(d.plays, [LIST, SONG, LIST])
  assert.equal(s.health().queued, null)
})

test('a song asked for while undertone has played no playlist goes back to what was playing, if it was a playlist', async () => {
  const d = fakeDevice()
  const s = createSpotify({ driver: d.driver, timers: { setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {} } })
  await s.play(SONG)
  assert.equal(s.health().queued, LIST)
})

test('a song that never starts does not leave a playlist waiting forever', async () => {
  const d = fakeDevice()
  let tick
  let t = 0
  const s = createSpotify({ driver: d.driver, now: () => t, timers: { setInterval: (f) => ((tick = f), 1), clearInterval() {}, setTimeout: () => 1, clearTimeout() {} } })
  await s.play(LIST)
  d.settle()
  await s.play(SONG)
  d.pending = null // Spotify never took it
  for (let i = 0; i < 20; i++) { t += 2000; await tick() }
  assert.equal(s.health().queued, null)
  assert.deepEqual(d.plays, [LIST, SONG])
})

// Codex RV-009's rig: a device whose state you set, and its interval jobs run by hand
const A = 'spotify:playlist:' + 'a'.repeat(22)
const B = 'spotify:playlist:' + 'b'.repeat(22)
const S2 = 'spotify:track:' + 's'.repeat(22)
const OLD = 'spotify:track:' + 'o'.repeat(22)
function rig() {
  let time = 0
  let id = 0
  const jobs = new Map()
  const plays = []
  const state = { ok: true, running: true, state: 'playing', uri: OLD, context: A, position: 30, duration: 200 }
  const driver = { name: 'fake', state: async () => ({ ...state }), play: async (u) => (plays.push(u), { ok: true }), pause: async () => ((state.state = 'paused'), { ok: true }) }
  const s = createSpotify({ driver, now: () => time, timers: { setInterval: (f) => (jobs.set(++id, f), id), clearInterval: (i) => jobs.delete(i), setTimeout: () => 1, clearTimeout() {} } })
  return { s, driver, state, plays, jobs, tick: async (ms) => { time += ms; for (const f of [...jobs.values()]) await f() } }
}

test('RV-009 F1: a mood change while your song is still to start waits for the song to end', async () => {
  const r = rig()
  await r.s.play(A)
  await r.s.play(S2)
  await r.s.play(B, { at: 'end' })
  Object.assign(r.state, { uri: S2, context: '', position: 2 })
  await r.tick(2000)
  assert.notEqual(r.plays.at(-1), B)
  Object.assign(r.state, { uri: 'spotify:track:' + 'x'.repeat(22), position: 1 })
  await r.tick(2000)
  assert.equal(r.plays.at(-1), B)
})

test('RV-009 F2: Stop while a song is still being sent leaves nothing waiting', async () => {
  const r = rig()
  await r.s.play(A)
  let finish
  r.driver.play = async () => { await new Promise((f) => (finish = f)); return { ok: true } }
  const pending = r.s.play(S2)
  for (let i = 0; i < 5 && !finish; i++) await Promise.resolve()
  await r.s.pause()
  finish()
  await pending
  assert.equal(r.s.health().queued, null)
  assert.equal(r.jobs.size, 0)
})

test('RV-009 F3: a song that never starts, with the device sitting paused, leaves nothing waiting after 30 s', async () => {
  const r = rig()
  await r.s.play(S2)
  r.state.state = 'paused'
  await r.tick(40000)
  assert.equal(r.s.health().queued, null)
  assert.equal(r.jobs.size, 0)
})

test('RV-009 F4: a playlist Spotify refused is not the one a song goes back to', async () => {
  const r = rig()
  await r.s.play(A)
  r.driver.play = async (u) => (r.plays.push(u), u === B ? { ok: false, status: 404 } : { ok: true })
  await r.s.play(B)
  await r.s.play(S2)
  assert.equal(r.s.health().queued, A)
})

test('your pick: something you chose in Spotify yourself is not replaced by a mood change; Spotify radio is', async () => {
  const r = rig()
  await r.s.play(A)
  // You put an album on from the Spotify app
  Object.assign(r.state, { uri: OLD, context: 'spotify:album:' + 'm'.repeat(22) })
  assert.equal((await r.s.status()).yours, true)
  const q = await r.s.play(B, { at: 'end' })
  assert.equal(q.yours, true)
  assert.equal(r.s.health().queued, null)
  // Taking it back is a play now (the page's Play, or Back to undertone)
  await r.s.play(B)
  assert.equal(r.plays.at(-1), B)
  // Spotify's own radio after a song is nobody's pick
  Object.assign(r.state, { context: 'spotify:station:track:' + 'x'.repeat(22) })
  assert.equal((await r.s.status()).yours, false)
  assert.equal((await r.s.play(A, { at: 'end' })).queued, true)
})
