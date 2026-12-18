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
