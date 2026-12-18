// Codex RV-008: an old duck's timer undoing a newer one, a failed restore on Stop never retried, and
// Spotify mode still playing synthesized layers or breaking on the drum kinds
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { createSpotify } from '../../bridge/spotify.mjs'

const read = (p) => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8')

function fakeClock() {
  let t = 0
  let seq = 0
  const jobs = new Map()
  const timers = {
    setTimeout: (f, ms) => { const id = ++seq; jobs.set(id, { f, at: t + ms }); return id },
    clearTimeout: (id) => jobs.delete(id),
    setInterval: (f, ms) => { const id = ++seq; jobs.set(id, { f, at: t + ms, every: ms }); return id },
    clearInterval: (id) => jobs.delete(id),
  }
  const advance = async (ms) => {
    const end = t + ms
    for (;;) {
      const next = [...jobs.entries()].filter(([, j]) => j.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      const [id, j] = next
      t = j.at
      if (j.every) j.at += j.every
      else jobs.delete(id)
      j.f()
      for (let i = 0; i < 20; i++) await Promise.resolve()
    }
    t = end
  }
  return { timers, now: () => t, advance, jobs }
}

test('F1: a short duck running out while a voice duck is being set does not lift the voice duck', async () => {
  const clock = fakeClock()
  let volume = 80
  let finish
  const driver = { name: 'fake', state: async () => ({ ok: true, running: true, state: 'playing', volume }), volume: async (v) => { if (v === 12) await new Promise((r) => (finish = r)); volume = v; return { ok: true } } }
  const s = createSpotify({ driver, timers: clock.timers, now: clock.now })
  await s.duck({ hold: 2 })
  await clock.advance(1900)
  const voice = s.duck({ hold: 120, depth: 0.15, exact: true })
  for (let i = 0; i < 20; i++) await Promise.resolve()
  await clock.advance(1000)
  finish()
  await voice
  await clock.advance(1800)
  assert.equal(volume, 12, 'still down for the voice')
  assert.equal(s.health().ducked, true)
  await clock.advance(120000)
  assert.equal(volume, 80, 'back to yours after it')
  assert.equal(s.health().ducked, false)
})

test('F2: Stop while Spotify refuses the volume keeps trying until it is back', async () => {
  const clock = fakeClock()
  let volume = 80
  let refuse = false
  const driver = { name: 'fake', state: async () => ({ ok: true, running: true, state: 'playing', volume }), volume: async (v) => (v === 80 && refuse ? { ok: false, status: 429 } : ((volume = v), { ok: true })), pause: async () => ({ ok: true }) }
  const s = createSpotify({ driver, timers: clock.timers, now: clock.now })
  await s.duck()
  refuse = true
  await s.pause()
  refuse = false
  await clock.advance(10000)
  assert.equal(volume, 80)
  assert.equal(s.health().ducked, false)
})

test('F3: in Spotify mode a style layer reaches neither the engine nor its fallback', () => {
  const h = read('web/index.html')
  const calls = []
  const c = vm.createContext({ SPOT: { on: true }, S: { engine: { layer: (...a) => calls.push(['layer', ...a]) } }, E: (...a) => calls.push(a) })
  vm.runInContext(h.slice(h.indexOf('const LAYER_FALLBACK = {'), h.indexOf('// ------------------------------------------------------------------ the drive')), c)
  vm.runInContext('layer("ostinato", [60], 0, 1, 0.3); S.engine = {}; layer("ostinato", [60], 0, 1, 0.3)', c)
  assert.deepEqual(calls, [])
})

test('F4: the Spotify engine keeps the Synth engine\'s properties as they are (drumKinds stays a list)', () => {
  const reg = new Map()
  const synth = { drumKinds: ['kick', 'brush'], init() {}, drum: () => 'hit' }
  reg.set('synth', { create: () => synth })
  const window = { UndertoneEngines: { add: (d) => reg.set(d.id, d), get: (id) => reg.get(id) } }
  vm.runInNewContext(read('web/engines/spotify.js'), { window, fetch: () => Promise.resolve({ json: () => ({ ok: true }) }) })
  const eng = reg.get('spotify').create()
  assert.ok(Array.isArray(eng.drumKinds))
  assert.equal(eng.drumKinds.includes('brush'), true)
  assert.equal(eng.drum(), 'hit')
})
