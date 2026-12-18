import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSpotify, toUri, DUCK, VOICE_DUCK, RELEASE_MS } from '../../bridge/spotify.mjs'

// A Spotify app in a box: answers the status script and keeps every command it was told
function fakeApp(o = {}) {
  const app = { running: true, state: 'playing', volume: 80, position: 10, duration: 200, uri: 'spotify:track:2fed1yXI1clOEddfGyKyH2', said: [], ...o }
  app.run = async (script) => {
    if (!app.running) return 'off'
    if (script.includes('player state as text')) return [app.state, app.volume, 'Song', 'Band', app.uri, app.position, app.duration].join('\t')
    const body = script.split('\n')[2]
    app.said.push(body)
    const v = /set sound volume to (\d+)/.exec(body)
    if (v) app.volume = Number(v[1])
    return ''
  }
  return app
}

// Timers you move by hand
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
  return { timers, now: () => t, advance }
}

test('only Spotify links and URIs get through, rebuilt from their parts', () => {
  assert.equal(toUri('https://open.spotify.com/playlist/37i9dQZF1DX0SM0LYsmbMT?si=abc'), 'spotify:playlist:37i9dQZF1DX0SM0LYsmbMT')
  assert.equal(toUri('https://open.spotify.com/intl-de/album/37i9dQZF1DX0SM0LYsmbMT'), 'spotify:album:37i9dQZF1DX0SM0LYsmbMT')
  assert.equal(toUri(' spotify:playlist:37i9dQZF1DX0SM0LYsmbMT '), 'spotify:playlist:37i9dQZF1DX0SM0LYsmbMT')
  // AppleScript never sees anything a page made up
  assert.equal(toUri('spotify:track:2fed1yXI1clOEddfGyKyH2" & do shell script "rm -rf ~'), null)
  assert.equal(toUri('https://evil.example/playlist/37i9dQZF1DX0SM0LYsmbMT'), null)
  assert.equal(toUri('spotify:user:37i9dQZF1DX0SM0LYsmbMT'), null)
  assert.equal(toUri(''), null)
})

test('off a Mac it says so and runs nothing', async () => {
  let ran = 0
  const s = createSpotify({ platform: 'win32', run: async () => { ran++; return '' } })
  assert.equal((await s.status()).ok, false)
  assert.equal((await s.play('spotify:playlist:37i9dQZF1DX0SM0LYsmbMT')).ok, false)
  assert.equal(ran, 0)
})

test('it never opens Spotify: closed, it reports that and plays nothing', async () => {
  const app = fakeApp({ running: false })
  const s = createSpotify({ platform: 'darwin', run: app.run })
  assert.deepEqual(await s.status(), { ok: true, running: false, queued: null, yours: false })
  const r = await s.play('spotify:playlist:37i9dQZF1DX0SM0LYsmbMT')
  assert.equal(r.ok, false)
  assert.match(r.error, /not open/)
})

test('play now starts the playlist; play at the end waits for the song to end', async () => {
  const app = fakeApp({ position: 150, duration: 200 })
  const c = fakeClock()
  const s = createSpotify({ platform: 'darwin', run: app.run, timers: c.timers, now: c.now })
  await s.play('spotify:playlist:37i9dQZF1DX0SM0LYsmbMT')
  assert.deepEqual(app.said, ['play track "spotify:playlist:37i9dQZF1DX0SM0LYsmbMT"'])

  app.said = []
  const r = await s.play('https://open.spotify.com/playlist/0vvXsWCC9xrXsKd4FyS8kM', { at: 'end' })
  assert.deepEqual(r, { ok: true, queued: true })
  await c.advance(5000)
  assert.deepEqual(app.said, [], 'the song is still playing')
  app.position = 199
  await c.advance(1000)
  assert.deepEqual(app.said, ['play track "spotify:playlist:0vvXsWCC9xrXsKd4FyS8kM"'])
  assert.equal(s.health().queued, null)
})

test('a newer change replaces the one waiting; paused, a change starts at once', async () => {
  const app = fakeApp({ position: 50 })
  const c = fakeClock()
  const s = createSpotify({ platform: 'darwin', run: app.run, timers: c.timers, now: c.now })
  await s.play('spotify:playlist:0vvXsWCC9xrXsKd4FyS8kM', { at: 'end' })
  await s.play('spotify:playlist:37i9dQZF1DX0SM0LYsmbMT', { at: 'end' })
  app.position = 199.5
  await c.advance(1000)
  assert.deepEqual(app.said, ['play track "spotify:playlist:37i9dQZF1DX0SM0LYsmbMT"'])

  app.said = []
  app.state = 'paused'
  const r = await s.play('spotify:playlist:0vvXsWCC9xrXsKd4FyS8kM', { at: 'end' })
  assert.equal(r.queued, undefined)
  assert.deepEqual(app.said, ['play track "spotify:playlist:0vvXsWCC9xrXsKd4FyS8kM"'])
})

test('a duck dips your volume, overlapping ducks stretch one dip, and it comes back to where you had it', async () => {
  const app = fakeApp({ volume: 80 })
  const c = fakeClock()
  const s = createSpotify({ platform: 'darwin', run: app.run, timers: c.timers, now: c.now })
  await s.duck({ hold: 2 })
  assert.equal(app.volume, Math.round(80 * DUCK))
  await c.advance(1500)
  await s.duck({ hold: 2 }) // a second call before the first lets go: one dip, held longer
  assert.equal(app.said.filter((x) => x.startsWith('set sound volume')).length, 1)
  await c.advance(1000)
  assert.equal(app.volume, Math.round(80 * DUCK), 'still down: the second duck holds it')
  await c.advance(1000 + RELEASE_MS)
  assert.equal(app.volume, 80)
  assert.equal(s.health().ducked, false)
})

test('a duck during the release dips again from your volume, not from the half-way one', async () => {
  const app = fakeApp({ volume: 60 })
  const c = fakeClock()
  const s = createSpotify({ platform: 'darwin', run: app.run, timers: c.timers, now: c.now })
  await s.duck({ hold: 1 })
  await c.advance(1000 + RELEASE_MS / 2)
  assert.ok(app.volume > 60 * DUCK && app.volume < 60)
  await s.duck({ hold: 1 })
  assert.equal(app.volume, Math.round(60 * DUCK))
  await c.advance(1000 + RELEASE_MS)
  assert.equal(app.volume, 60)
})

test('nothing playing, nothing to duck; leaving puts a ducked volume back', async () => {
  const app = fakeApp({ state: 'paused', volume: 70 })
  const c = fakeClock()
  const s = createSpotify({ platform: 'darwin', run: app.run, timers: c.timers, now: c.now })
  assert.deepEqual(await s.duck({ hold: 2 }), { ok: true, ducked: false })
  assert.equal(app.volume, 70)

  app.state = 'playing'
  await s.duck({ hold: 5 })
  assert.equal(app.volume, Math.round(70 * DUCK))
  await s.restore()
  assert.equal(app.volume, 70)
  await c.advance(10_000)
  assert.equal(app.volume, 70, 'no release left behind to move it again')
})

test('a voice duck goes deeper than a call\'s, and the turn\'s end sets when it lets go', async () => {
  const app = fakeApp({ volume: 80 })
  const c = fakeClock()
  const s = createSpotify({ platform: 'darwin', run: app.run, timers: c.timers, now: c.now })
  await s.duck({ hold: 2 }) // a call
  assert.equal(app.volume, Math.round(80 * DUCK))
  await s.duck({ hold: 120, depth: VOICE_DUCK, exact: true }) // a spoken prompt
  assert.equal(app.volume, Math.round(80 * VOICE_DUCK))
  await s.duck({ hold: 2 }) // a call while the voice holds it down: no shallower, no shorter
  assert.equal(app.volume, Math.round(80 * VOICE_DUCK))
  await c.advance(10_000)
  await s.duck({ hold: 5, depth: VOICE_DUCK, exact: true }) // the answer: five seconds of reading
  await c.advance(5000 + RELEASE_MS)
  assert.equal(app.volume, 80)
})

test('a bridge killed mid-duck leaves a note, and the next one puts your volume back from it', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const stateFile = join(mkdtempSync(join(tmpdir(), 'ut-spot-')), 'spotify-duck.json')
  const app = fakeApp({ volume: 90 })
  const c = fakeClock()
  const dead = createSpotify({ platform: 'darwin', run: app.run, timers: c.timers, now: c.now, stateFile })
  await dead.duck({ hold: 30 })
  assert.equal(app.volume, Math.round(90 * DUCK))
  // ...and it's gone, without putting it back. The next bridge:
  const next = createSpotify({ platform: 'darwin', run: app.run, timers: c.timers, now: c.now, stateFile })
  assert.deepEqual(await next.recover(), { ok: true, recovered: true })
  assert.equal(app.volume, 90)
  assert.deepEqual(await next.recover(), { ok: true, recovered: false }, 'once')

  // A clean release leaves no note
  await next.duck({ hold: 1 })
  await c.advance(1000 + RELEASE_MS)
  app.volume = 30 // you turned it down yourself
  assert.deepEqual(await createSpotify({ platform: 'darwin', run: app.run, timers: c.timers, now: c.now, stateFile }).recover(), { ok: true, recovered: false })
  assert.equal(app.volume, 30)
})
