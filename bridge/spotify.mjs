// Spotify as undertone's band: the music is Spotify's and undertone keeps what tells you something (calls,
// sour notes, the asks) on top. It plays on the Mac's desktop app (macDriver: AppleScript through osascript,
// no account setup) or on any Spotify Connect device such as a PS5 (bridge/spotify-connect.mjs: the Web API,
// your account connected once). Nothing billed; starting a chosen playlist needs Premium.
//
//   status()               { ok, running, state, volume, track, artist, uri, position, duration, queued }
//   play(uri, { at })      at 'now' starts it at once; 'end' when the song playing ends (a lead change
//                          lands on a song boundary, the way the DJ lands one on a phrase)
//   next(), pause(), resume()
//   duck({ hold, depth, exact })
//                          the volume down to `depth` of yours (DUCK, or VOICE_DUCK while a voice call reads
//                          an answer aloud) for `hold` seconds, then back up over RELEASE. Ducks that overlap
//                          make one dip, as deep as the deepest and as long as the longest; `exact` sets the
//                          end instead (a voice turn that ended says how long the reading takes)
//
// On the Mac it never opens Spotify: every script asks whether the app is running first. Only Spotify URIs and
// open.spotify.com links are accepted, rebuilt from their parts, so nothing a page sends reaches
// AppleScript as code.

import { execFile } from 'node:child_process'
import fs from 'node:fs'

export const DUCK = 0.4 // of your volume, while a call, a sour note or an ask plays
export const VOICE_DUCK = 0.15 // while a voice call's answer is read aloud
export const RELEASE_MS = 1800 // back up over this long, in a few steps
const STEPS = 4
const POLL_MS = 1000 // while a playlist waits for the song to end
const END_SLACK_S = 1.5 // that close to the end counts as the end

const KINDS = new Set(['playlist', 'album', 'track', 'artist', 'show', 'episode'])

// spotify:playlist:<id>, or a https://open.spotify.com/playlist/<id>?si=... link: the URI, or null
export function toUri(s) {
  s = String(s || '').trim()
  let m = /^spotify:([a-z]+):([A-Za-z0-9]{22})$/.exec(s)
  if (!m) m = /^https:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?([a-z]+)\/([A-Za-z0-9]{22})(?:[?#].*)?$/.exec(s)
  return m && KINDS.has(m[1]) ? 'spotify:' + m[1] + ':' + m[2] : null
}

const running = (body, fallback = '"off"') => `if application "Spotify" is running then\ntell application "Spotify"\n${body}\nend tell\nelse\nreturn ${fallback}\nend if`

const STATUS = running([
  'set out to (player state as text) & tab & (sound volume as text)',
  'try',
  'set t to current track',
  'set out to out & tab & (name of t) & tab & (artist of t) & tab & (spotify url of t) & tab & (player position as text) & tab & ((duration of t) / 1000 as text)',
  'end try',
  'return out',
].join('\n'))

// run(script) -> Promise<string>: osascript by default; tests pass their own
export function osascript(script) {
  return new Promise((resolve, reject) => {
    execFile('osascript', ['-e', script], { timeout: 4000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout).trim())))
  })
}

// AppleScript prints numbers with the system's decimal separator
const num = (s) => Number(String(s || '').replace(',', '.'))

// The Mac's desktop app, through AppleScript. Every driver answers the same calls (state, play, pause,
// resume, next, volume); bridge/spotify-connect.mjs is the other one, for any Spotify Connect device.
export function macDriver({ run = osascript, platform = process.platform } = {}) {
  const mac = platform === 'darwin'
  const off = () => ({ ok: false, error: 'the Spotify app on this Mac is reachable only on a Mac: pick a Spotify Connect device instead' })
  async function tell(body) {
    if (!mac) return off()
    try {
      const out = await run(running(body))
      return out === 'off' ? { ok: false, error: 'Spotify is not open' } : { ok: true }
    } catch (err) {
      return { ok: false, error: 'osascript: ' + String(err.message || err).slice(0, 200) }
    }
  }
  return {
    name: 'mac',
    mac,
    pollMs: POLL_MS,
    async state() {
      if (!mac) return off()
      try {
        const out = await run(STATUS)
        if (out === 'off') return { ok: true, running: false }
        const [state, volume, track, artist, uri, position, duration] = out.split('\t')
        return { ok: true, running: true, state, volume: num(volume), track: track || '', artist: artist || '', uri: uri || '', position: num(position), duration: num(duration), device: 'this Mac' }
      } catch (err) {
        return { ok: false, error: 'osascript: ' + String(err.message || err).slice(0, 200) }
      }
    },
    play: (uri) => tell(`play track "${uri}"`),
    pause: () => tell('pause'),
    resume: () => tell('play'),
    next: () => tell('next track'),
    volume: (v) => tell(`set sound volume to ${Math.max(0, Math.min(100, Math.round(v)))}`),
  }
}

// stateFile: where your volume is noted while a duck holds it down, so a bridge that was killed mid-duck
// (no chance to put it back) is put right by the next one: recover()
// driver: a driver, or a function giving the one in use now (the bridge switches between the Mac and a
// Connect device); without one, the Mac's app through `run`
export function createSpotify({ run = osascript, platform = process.platform, now = () => Date.now(), timers = globalThis, stateFile = null, driver = null } = {}) {
  const mac = platform === 'darwin'
  const fallback = macDriver({ run, platform })
  const D = () => (typeof driver === 'function' ? driver() : driver) || fallback
  const duck = { base: null, depth: 1, until: 0, timer: null, release: null, driver: null }
  const queue = { uri: null, timer: null }
  let last = null // the newest status, for /health

  async function status() {
    const s = await D().state()
    if (!s.ok) return s
    return (last = { ...s, queued: queue.uri })
  }

  function clearQueue() {
    if (queue.timer) timers.clearInterval(queue.timer)
    queue.timer = null
    queue.uri = null
  }

  async function play(input, { at = 'now' } = {}) {
    const uri = toUri(input)
    if (!uri) return { ok: false, error: 'not a Spotify link or URI' }
    if (at === 'end') {
      const s = await status()
      // Nothing playing (paused, stopped, closed): there's no song to wait for
      if (s.ok && s.running && s.state === 'playing') {
        if (s.uri === uri || s.context === uri) { clearQueue(); return { ok: true, queued: false, same: true } }
        clearQueue()
        queue.uri = uri
        queue.timer = timers.setInterval(checkEnd, D().pollMs || POLL_MS)
        return { ok: true, queued: true }
      }
    }
    clearQueue()
    return D().play(uri)
  }

  let checking = false
  async function checkEnd() {
    if (checking || !queue.uri) return
    checking = true
    try {
      const s = await status()
      if (!s.ok || !s.running) return clearQueue()
      if (s.state !== 'playing') return // paused: wait
      if (s.duration > 0 && s.position >= s.duration - END_SLACK_S) {
        const uri = queue.uri
        clearQueue()
        await D().play(uri)
      }
    } finally {
      checking = false
    }
  }

  // A duck's volume goes to the driver it started on, even if the target changes under it
  const setVolume = (v, d = duck.driver || D()) => d.volume(v)

  async function duckFor({ hold = 2, depth = DUCK, exact = false } = {}) {
    hold = Math.max(0.2, Math.min(120, Number(hold) || 2))
    depth = Math.max(0, Math.min(1, Number.isFinite(Number(depth)) ? Number(depth) : DUCK))
    const until = now() + hold * 1000
    if (duck.release) {
      timers.clearInterval(duck.release)
      duck.release = null
      duck.depth = depth
      await setVolume(duck.base * depth)
    } else if (duck.base == null) {
      const s = await status()
      // Nothing playing, or a device that doesn't take volume from outside (some consoles): no duck
      if (!s.ok || !s.running || s.state !== 'playing' || !Number.isFinite(s.volume)) return { ok: true, ducked: false }
      duck.driver = D()
      duck.base = s.volume
      duck.depth = depth
      note(duck.base)
      await setVolume(duck.base * depth)
    } else if (depth < duck.depth) {
      duck.depth = depth
      await setVolume(duck.base * depth)
    }
    duck.until = exact ? until : Math.max(duck.until, until)
    if (duck.timer) timers.clearTimeout(duck.timer)
    duck.timer = timers.setTimeout(release, duck.until - now())
    return { ok: true, ducked: true }
  }

  function release() {
    duck.timer = null
    const base = duck.base
    const from = duck.depth
    let step = 0
    duck.release = timers.setInterval(() => {
      step += 1
      setVolume(base * (from + (1 - from) * (step / STEPS)))
      if (step >= STEPS) {
        timers.clearInterval(duck.release)
        duck.release = null
        duck.base = null
        duck.depth = 1
        duck.until = 0
        duck.driver = null
        note(null)
      }
    }, RELEASE_MS / STEPS)
  }

  // Leave the volume where you had it (the bridge is leaving, or the page stopped)
  async function restore() {
    if (duck.timer) timers.clearTimeout(duck.timer)
    if (duck.release) timers.clearInterval(duck.release)
    duck.timer = duck.release = null
    if (duck.base != null) { const b = duck.base; const d = duck.driver || D(); duck.base = null; duck.driver = null; duck.depth = 1; duck.until = 0; note(null); await setVolume(b, d) }
  }

  function note(base) {
    if (!stateFile) return
    try {
      if (base == null) fs.rmSync(stateFile, { force: true })
      else fs.writeFileSync(stateFile, JSON.stringify({ base, at: now(), driver: (duck.driver || D()).name }) + '\n')
    } catch {}
  }

  // A note left by a bridge that died mid-duck: your volume back, if it's still where a duck left it
  // (lower than the note), and only from the last hour
  async function recover() {
    if (!stateFile) return { ok: true, recovered: false }
    let j = null
    try { j = JSON.parse(fs.readFileSync(stateFile, 'utf8')) } catch { return { ok: true, recovered: false } }
    note(null)
    if (!j || !Number.isFinite(j.base) || !(now() - j.at < 3_600_000)) return { ok: true, recovered: false }
    if ((j.driver || 'mac') !== D().name) return { ok: true, recovered: false } // a duck on another target
    const s = await status()
    if (!s.ok || !s.running || !(s.volume < j.base)) return { ok: true, recovered: false }
    const r = await setVolume(j.base)
    return { ...r, recovered: r.ok }
  }

  return {
    mac,
    recover,
    status,
    play,
    next: () => D().next(),
    pause: async () => { clearQueue(); await restore(); return D().pause() },
    resume: () => D().resume(),
    // Before the target changes: a duck put back where it started, a waiting change dropped
    switching: async () => { clearQueue(); await restore() },
    duck: duckFor,
    restore,
    health: () => ({ mac, target: D().name, running: last ? !!last.running : null, queued: queue.uri, ducked: duck.base != null }),
  }
}
