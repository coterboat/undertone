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

// Of your volume, while a call, a sour note or an ask plays: a light dip, enough for the tone to come through
// (0.4 was too much on a PS5 through a TV: Alex, 12-18). A voice call's answer goes further (VOICE_DUCK)
export const DUCK = 0.7
export const VOICE_DUCK = 0.15 // while a voice call's answer is read aloud
const RETRY_MS = 5000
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
// context(trackUri): the playlist behind the track the app is playing, from somewhere that knows (AppleScript
// names no playlist; with your account connected, Spotify's Web API does). Without one, context stays
// unknown and nothing counts as your pick on the Mac (RV-011 F1)
export function macDriver({ run = osascript, platform = process.platform, context = null } = {}) {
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
        const s = { ok: true, running: true, state, volume: num(volume), track: track || '', artist: artist || '', uri: uri || '', position: num(position), duration: num(duration), device: 'this Mac' }
        if (context && s.uri) {
          const c = await Promise.resolve(context(s.uri)).catch(() => undefined)
          if (typeof c === 'string') s.context = c
        }
        return s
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
  const queue = { uri: null, timer: null, track: null, seen: true, at: 0, song: false }
  // Every play, Stop and target switch starts a new turn: a play still waiting on Spotify when a newer one
  // came along leaves nothing behind (RV-009 F2)
  let turn = 0
  let list = null // the playlist (album, artist, show) undertone played last: where a one-off song goes back to
  const isList = (u) => /^spotify:(playlist|album|artist|show):/.test(u || '')
  let last = null // the newest status, for /health
  // Your pick: a playlist, album or artist on the device that undertone didn't start (you changed direction in
  // the Spotify app). The DJ's mood changes leave it alone; Play or Back to undertone takes the music back.
  // Spotify's own radio (a station, nothing at all) is nobody's pick. Alex, 12-18
  const yours = (s) => !!(s && s.running && s.state === 'playing' && isList(s.context) && s.context !== list && s.context !== queue.uri)

  let failure = '' // a change Spotify kept refusing, until the next one lands
  async function status() {
    const s = await D().state()
    if (!s.ok) return s
    return (last = { ...s, queued: queue.uri, yours: yours(s), ...(failure ? { error: failure } : {}) })
  }

  function clearQueue() {
    if (queue.timer) timers.clearInterval(queue.timer)
    queue.timer = null
    queue.uri = null
    queue.track = null
    queue.seen = true
    queue.song = false
    queue.fails = 0
  }

  function wait(uri, track, seen, song = false) {
    queue.uri = uri
    queue.track = track
    queue.seen = seen
    queue.song = song
    queue.at = now()
    queue.timer = timers.setInterval(checkEnd, D().pollMs || POLL_MS)
  }

  // auto: the DJ's own change (a takeover), not you: it leaves your pick alone like a change at a song's end
  async function play(input, { at = 'now', auto = false } = {}) {
    const uri = toUri(input)
    if (!uri) return { ok: false, error: 'not a Spotify link or URI' }
    if (auto && at !== 'end') {
      const s = await status()
      if (s.ok && s.yours) return { ok: true, queued: false, yours: true } // RV-012 F1
    }
    if (at === 'end') {
      // A song you asked for is still to play out (or still being sent): the change waits behind it, the song
      // isn't cut (RV-009 F1, RV-010 F2). A change at a song's end never cancels a play: it isn't a new turn
      if (queue.song && queue.uri) { queue.uri = uri; return { ok: true, queued: true } }
      const t = turn
      const s = await status()
      if (t !== turn || (queue.song && queue.uri)) {
        if (queue.song && queue.uri) { queue.uri = uri; return { ok: true, queued: true } }
        return { ok: true, queued: false, superseded: true }
      }
      if (s.ok && s.yours) return { ok: true, queued: false, yours: true }
      // Nothing playing (paused, stopped, closed): there's no song to wait for
      if (s.ok && s.running && s.state === 'playing') {
        if (s.uri === uri || s.context === uri) { clearQueue(); return { ok: true, queued: false, same: true } }
        clearQueue()
        wait(uri, s.uri, true)
        return { ok: true, queued: true }
      }
    }
    const mine = ++turn
    clearQueue()
    // A single song (asked for by a session or on a voice call) is a one-off: once it ends, back to the
    // playlist undertone was playing, not on to Spotify's autoplay radio of that song
    if (!isList(uri)) {
      const s = list ? null : await status()
      if (mine !== turn) return { ok: true, superseded: true }
      // A mood change that came in meanwhile is where it goes back to
      const back = queue.uri || list || (s && s.ok && isList(s.context) ? s.context : null)
      clearQueue()
      // Waiting before the song is even sent, so a mood change in the meantime lines up behind it (RV-010 F2)
      if (back) wait(back, uri, false, true)
      const r = await D().play(uri)
      if (!(r && r.ok !== false) && mine === turn && queue.track === uri) clearQueue()
      return r
    }
    const r = await D().play(uri)
    // Only a playlist that started, and only the newest one asked for, is one to come back to (RV-009 F4, RV-012 F4)
    if (r && r.ok !== false && isList(uri) && mine === turn) list = uri
    return r
  }

  let checking = false
  async function checkEnd() {
    if (checking || !queue.uri) return
    checking = true
    const asked = queue.uri
    const t = turn
    try {
      const s = await status()
      // Stop or a newer play while Spotify answered: this poll's change is gone (RV-012 F3)
      if (t !== turn || queue.uri !== asked) return
      // A song just asked for: Spotify reports it a poll or two late, and the track before it is not its end.
      // One never seen playing within 30 s (Spotify didn't take it, or sat paused) leaves nothing waiting (RV-009 F3)
      if (!queue.seen) {
        if (s.ok && s.running && s.state === 'playing' && s.uri === queue.track) queue.seen = true
        else if (now() - queue.at > 30_000) clearQueue()
        return
      }
      if (!s.ok || !s.running) return clearQueue()
      // A song you asked for that ran out with nothing after it (stopped at its start or its end): it's over,
      // back to the playlist. Paused part-way is just a pause (RV-012 F2)
      const over = queue.song && s.state !== 'playing' && (s.uri !== queue.track || s.position <= 0.5 || (s.duration > 0 && s.position >= s.duration - END_SLACK_S))
      if (s.state !== 'playing' && !over) return // paused: wait
      // You put something on yourself while a change waited: your pick stays, the change is dropped (RV-010 F1)
      if (s.yours) return clearQueue()
      // The song's last seconds, or the next song already started (a poll can miss the last seconds:
      // the Connect driver looks every 2 s)
      const changed = queue.track && s.uri && s.uri !== queue.track
      if (over || changed || (s.duration > 0 && s.position >= s.duration - END_SLACK_S)) {
        // Kept until Spotify takes it: refused (rate limited, offline), it's tried on the next polls, then
        // given up and reported (RV-011 F3)
        const uri = queue.uri
        const r = await D().play(uri)
        if (r && r.ok !== false) {
          if (queue.uri === uri) clearQueue()
          if (isList(uri)) list = uri
          failure = ''
        } else if (queue.uri === uri && ++queue.fails >= 3) {
          clearQueue()
          failure = 'Spotify did not go back to the playlist: ' + ((r && (r.error || r.status)) || 'no answer')
        }
      }
    } finally {
      checking = false
    }
  }

  // A duck's volume goes to the driver it started on, even if the target changes under it
  const setVolume = async (v, d = duck.driver || D()) => (await d.volume(v)) || { ok: true }

  // Duck changes run one at a time: two calls asking at once must not both read the volume as "yours"
  // (the second would read the first's ducked level and keep it). RV-007 F2
  let chain = Promise.resolve()
  const serial = (fn) => (...a) => {
    const p = chain.then(() => fn(...a))
    chain = p.catch(() => {})
    return p
  }

  // A duck's end, run in turn with the duck changes; a timer a newer duck replaced does nothing (RV-008 F1)
  function arm(ms) {
    if (duck.timer) timers.clearTimeout(duck.timer)
    const id = timers.setTimeout(serial(async () => { if (duck.timer === id) release() }), Math.max(0, ms))
    duck.timer = id
  }

  const duckFor = serial(async ({ hold = 2, depth = DUCK, exact = false } = {}) => {
    // Whatever runs out while this duck is being set waits for it, then finds itself replaced
    if (duck.timer) { timers.clearTimeout(duck.timer); duck.timer = null }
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
    arm(duck.until - now())
    return { ok: true, ducked: true }
  })

  // Back to your volume, and only then forgotten: a volume Spotify refused to take (offline, rate
  // limited) keeps the duck and its note, to try again and for the next bridge's recover(). RV-007 F1
  const settle = async (base, d) => {
    const r = await setVolume(base, d)
    if (!r.ok) return r
    duck.base = null
    duck.depth = 1
    duck.until = 0
    duck.driver = null
    note(null)
    return r
  }

  function release() {
    duck.timer = null
    if (duck.base == null) return
    const base = duck.base
    const from = duck.depth
    let step = 0
    const id = timers.setInterval(serial(async () => {
      if (duck.release !== id) return // a newer duck took over
      step += 1
      if (step < STEPS) return void (await setVolume(base * (from + (1 - from) * (step / STEPS))))
      timers.clearInterval(id)
      duck.release = null
      const r = await settle(base, duck.driver)
      if (!r.ok) { duck.depth = 1; arm(RETRY_MS) }
    }), RELEASE_MS / STEPS)
    duck.release = id
  }

  // Leave the volume where you had it (the bridge is leaving, or the page stopped)
  const restore = serial(async () => {
    if (duck.timer) timers.clearTimeout(duck.timer)
    if (duck.release) timers.clearInterval(duck.release)
    duck.timer = duck.release = null
    if (duck.base == null) return { ok: true }
    const r = await settle(duck.base, duck.driver || D())
    // Refused (offline, rate limited): keep trying while the bridge lives (RV-008 F2)
    if (!r.ok) { duck.depth = 1; arm(RETRY_MS) }
    return r
  })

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
    if (!j || !Number.isFinite(j.base) || !(now() - j.at < 3_600_000)) { note(null); return { ok: true, recovered: false } }
    // A duck on another target, or Spotify not answering: the note stays for a later start (an hour at most)
    if ((j.driver || 'mac') !== D().name) return { ok: true, recovered: false }
    const s = await status()
    if (!s.ok || !s.running) return { ok: true, recovered: false }
    if (!(s.volume < j.base)) { note(null); return { ok: true, recovered: false } }
    const r = await setVolume(j.base)
    if (r.ok) note(null)
    return { ...r, recovered: r.ok }
  }

  return {
    mac,
    recover,
    status,
    play,
    next: () => D().next(),
    pause: async () => { turn += 1; clearQueue(); await restore(); return D().pause() },
    resume: () => D().resume(),
    // Before the target changes: a duck put back where it started, a waiting change dropped
    switching: async () => { turn += 1; clearQueue(); await restore() },
    duck: duckFor,
    restore,
    health: () => ({ mac, target: D().name, running: last ? !!last.running : null, queued: queue.uri, ducked: duck.base != null }),
  }
}
