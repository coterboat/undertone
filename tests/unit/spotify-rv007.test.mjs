// Codex RV-007: a lost restore, overlapping ducks, a crash on a network error, a missed song end
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSpotify, DUCK } from '../../bridge/spotify.mjs'
import { createConnect } from '../../bridge/spotify-connect.mjs'

const idle = { setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {} }
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ut-rv7-')), 'duck.json')

test('F1: a restore Spotify refused leaves the duck noted, so the next bridge still puts the volume back', async () => {
  let volume = 80
  let refuse = true
  const driver = { name: 'connect', state: async () => ({ ok: true, running: true, state: 'playing', volume }), volume: async (v) => (v === 80 && refuse ? { ok: false, status: 429 } : ((volume = v), { ok: true })) }
  const stateFile = tmp()
  const s = createSpotify({ driver, stateFile, now: () => 0, timers: idle })
  await s.duck()
  await s.restore()
  assert.equal(volume, Math.round(80 * DUCK))
  assert.equal(fs.existsSync(stateFile), true, 'the note stays until the volume is back')
  assert.equal(s.health().ducked, true)
  refuse = false
  const next = createSpotify({ driver, stateFile, now: () => 0, timers: idle })
  assert.equal((await next.recover()).recovered, true)
  assert.equal(volume, 80)
  assert.equal(fs.existsSync(stateFile), false)
})

test('F2: two ducks asked at once share the one volume you had', async () => {
  let volume = 80
  const pending = []
  const driver = { name: 'fake', state: () => new Promise((r) => pending.push(r)), volume: async (v) => ((volume = v), { ok: true }) }
  const s = createSpotify({ driver, timers: idle })
  const a = s.duck()
  const b = s.duck()
  for (let i = 0; i < 5 && !pending.length; i++) await Promise.resolve()
  pending.shift()({ ok: true, running: true, state: 'playing', volume })
  await a
  for (let i = 0; i < 5 && !pending.length; i++) await Promise.resolve()
  if (pending.length) pending.shift()({ ok: true, running: true, state: 'playing', volume })
  await b
  await s.restore()
  assert.equal(volume, 80)
})

test('F3: Spotify unreachable during sign-in or a token refresh is an error, not a crash', async () => {
  const file = path.join(path.dirname(tmp()), 'spotify.json')
  const c = createConnect({ file, fetch: async () => { throw new Error('offline') } })
  const { url } = c.login({ clientId: 'a'.repeat(32), redirectUri: 'http://127.0.0.1:4747/spotify/callback' })
  const r = await c.callback({ code: 'good', state: new URL(url).searchParams.get('state') })
  assert.equal(r.ok, false)
  assert.match(r.error, /offline/)
  fs.writeFileSync(file, JSON.stringify({ clientId: 'a'.repeat(32), refreshToken: 'r', target: { id: 'x', name: 'PS5' } }))
  const d = createConnect({ file, fetch: async () => { throw new Error('offline') } })
  assert.equal((await d.driver.state()).ok, false)
})

test('F4: a queued playlist lands when the song changes, even if no poll caught its last seconds', async () => {
  let tick
  let t = 0
  const plays = []
  const driver = { name: 'connect', pollMs: 2000, state: async () => ({ ok: true, running: true, state: 'playing', uri: 'track' + Math.floor(t / 200000), position: (t % 200000) / 1000, duration: 200 }), play: async (u) => (plays.push(u), { ok: true }) }
  const s = createSpotify({ driver, timers: { setInterval: (f) => ((tick = f), 1), clearInterval() {} } })
  await s.play('spotify:playlist:37i9dQZF1DX0SM0LYsmbMT', { at: 'end' })
  for (t = 2000; t <= 600000; t += 2000) await tick()
  assert.deepEqual(plays, ['spotify:playlist:37i9dQZF1DX0SM0LYsmbMT'])
  assert.equal(s.health().queued, null)
})

test('F5: a mood change under a voice call keeps every engine down, SuperCollider included', async () => {
  const vm = await import('node:vm')
  const h = fs.readFileSync(new URL('../../web/index.html', import.meta.url), 'utf8')
  const levels = []
  const S = { playing: true, volume: 0, voiceUntil: 0, audio: { master: { gain: { value: 1, rampTo() {} } } } }
  const c = vm.createContext({ S, SPOT: { on: false }, mood: () => ({ trim: 0 }), wall: () => 0, E: (k, v) => levels.push(v), Tone: { getDestination: () => ({ volume: { rampTo() {} } }) }, setTimeout: () => 1, clearTimeout() {}, spot() {} })
  vm.runInContext(h.slice(h.indexOf('const levelDb ='), h.indexOf('function setEngine(id)')), c)
  vm.runInContext('voiceDuck(60); applyMoodLevel(2)', c)
  assert.deepEqual(levels, [0.25, 0.25])
})
