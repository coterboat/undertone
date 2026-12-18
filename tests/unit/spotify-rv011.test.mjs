// Codex RV-011: your pick on the Mac app (AppleScript names no playlist), a Play racing Stop, a refused
// return to the playlist after a song
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { createSpotify, macDriver } from '../../bridge/spotify.mjs'

const u = (k, c) => 'spotify:' + k + ':' + c.repeat(22)
const A = u('playlist', 'a'), B = u('playlist', 'b'), M = u('album', 'm')

test('F1: on the Mac app, with your account connected, your pick is seen through Spotify\'s own record of it', async () => {
  // The Mac app via AppleScript: a track, no playlist
  const run = async () => ['playing', '80', 'Song', 'Band', u('track', 'm'), '30', '200000'].join('\t')
  const ctx = async (uri) => (uri === u('track', 'm') ? M : '')
  const d = macDriver({ run, platform: 'darwin', context: ctx })
  assert.equal((await d.state()).context, M)
  const plays = []
  const s = createSpotify({ driver: { ...d, play: async (x) => (plays.push(x), { ok: true }) }, timers: { setInterval: () => 1, clearInterval() {} } })
  const q = await s.play(B, { at: 'end' })
  assert.equal(q.yours, true)
})

test('F1: with no way to tell, the Mac app counts nothing as your pick (the DJ still changes moods)', async () => {
  const run = async () => ['playing', '80', 'Song', 'Band', u('track', 'm'), '30', '200000'].join('\t')
  const d = macDriver({ run, platform: 'darwin' })
  assert.equal((await d.state()).context, undefined)
})

test('F3: a return to the playlist Spotify refused is tried again, then reported, not dropped silently', async () => {
  let tick
  const plays = []
  let refuse = 0
  const state = { ok: true, running: true, state: 'playing', uri: u('track', 's'), context: '', position: 30, duration: 200 }
  const driver = { state: async () => ({ ...state }), play: async (x) => { plays.push(x); if (x === A && refuse-- > 0) return { ok: false, status: 429 }; return { ok: true } } }
  const s = createSpotify({ driver, timers: { setInterval: (f) => ((tick = f), 1), clearInterval() {} } })
  await s.play(A)
  plays.length = 0
  refuse = 2
  await s.play(u('track', 's'))
  Object.assign(state, { uri: u('track', 's') })
  await tick()
  Object.assign(state, { uri: u('track', 'r'), context: 'spotify:station:x' })
  await tick()
  assert.equal(s.health().queued, A, 'still waiting after a refusal')
  await tick()
  await tick()
  assert.deepEqual(plays.filter((x) => x === A).length, 3)
  assert.equal(s.health().queued, null)

  // Refused every time: it gives up, and says so
  refuse = 99
  await s.play(u('track', 's'))
  Object.assign(state, { uri: u('track', 's'), context: '' })
  await tick()
  Object.assign(state, { uri: u('track', 'q') })
  for (let i = 0; i < 6; i++) await tick()
  assert.equal(s.health().queued, null)
  assert.match((await s.status()).error || '', /did not go back/)
})

test('F2: Stop pressed while Play is still asking Spotify what is on: nothing resumes', async () => {
  const h = fs.readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8')
  const sent = []
  let answer
  const c = vm.createContext({
    SPOT: { on: true, lists: { lofi: A }, gen: 0 }, S: { playing: true, moodKey: 'lofi' },
    spotLoadLists: async () => {}, spotListFor: () => A, spotUri: (x) => x,
    fetch: () => new Promise((r) => (answer = r)),
    spot: async (b) => (sent.push(b.op), { ok: true }), spotForMood: () => sent.push('mood'), spotSay() {}, spotPoll() {}, setTimeout() {},
  })
  vm.runInContext(h.slice(h.indexOf('async function spotStart()'), h.indexOf('function spotSay(')), c)
  const p = vm.runInContext('spotStart()', c)
  for (let i = 0; i < 5 && !answer; i++) await Promise.resolve()
  vm.runInContext('S.playing = false; SPOT.gen += 1', c)
  answer({ json: async () => ({ ok: true, context: A }) })
  await p
  assert.deepEqual(sent, [])
})
