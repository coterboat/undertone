// Spotify Connect: undertone plays on any of your Spotify devices (a PS5, a speaker, a phone) through the
// Spotify Web API, not just the Mac's desktop app (bridge/spotify.mjs drives that one). It needs your
// Spotify account connected once: an app of your own at developer.spotify.com gives a client ID (not a
// secret), and you sign in from the page (OAuth with PKCE, so there's no client secret anywhere). The
// tokens live in ~/.config/undertone/spotify.json, readable by you only, and never leave this machine
// except to Spotify. The Web API is free; playing on a device needs Premium.
//
// The device must have Spotify open to show up (on a PS5: the Spotify app running, signed in to the same
// account). Some devices don't take volume from outside (`supports_volume`): there, undertone can start,
// pause and change the music, but it can't duck it.
//
// createConnect({ file, fetch, now }) -> {
//   configured(), connected(), target(), setTarget({ id, name }), clientId()
//   login({ clientId, redirectUri }) -> { url }        the Spotify sign-in page to open
//   callback({ code, state }) -> { ok, error }          the sign-in's answer, at the redirect URI
//   devices() -> { ok, devices: [{ id, name, type, active, volume }] }
//   driver: { state, play, pause, resume, next, volume, pollMs, name }   for createSpotify
// }

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const API = 'https://api.spotify.com/v1'
const ACCOUNTS = 'https://accounts.spotify.com'
const SCOPES = 'user-read-playback-state user-modify-playback-state'
const CONTEXT = new Set(['playlist', 'album', 'artist', 'show'])

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export function createConnect({ file, fetch = globalThis.fetch, now = () => Date.now() } = {}) {
  let cfg = read()
  let pending = null // { state, verifier, redirectUri, clientId, at }

  function read() {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {} } catch { return {} }
  }
  function write() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 })
      fs.chmodSync(file, 0o600)
    } catch {}
  }

  const clientId = () => (typeof cfg.clientId === 'string' ? cfg.clientId : '')
  const connected = () => !!(clientId() && cfg.refreshToken)

  function login({ clientId: id, redirectUri }) {
    id = String(id || clientId()).trim()
    if (!/^[A-Za-z0-9]{32}$/.test(id)) return { ok: false, error: 'a Spotify client ID is 32 letters and digits (developer.spotify.com, your app, Settings)' }
    const verifier = b64url(crypto.randomBytes(48))
    const state = b64url(crypto.randomBytes(16))
    pending = { state, verifier, redirectUri, clientId: id, at: now() }
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest())
    const q = new URLSearchParams({ client_id: id, response_type: 'code', redirect_uri: redirectUri, scope: SCOPES, state, code_challenge_method: 'S256', code_challenge: challenge })
    return { ok: true, url: ACCOUNTS + '/authorize?' + q }
  }

  async function token(params) {
    let r
    try {
      r = await fetch(ACCOUNTS + '/api/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() })
    } catch (err) {
      return { ok: false, error: 'Spotify did not answer: ' + String(err.message || err).slice(0, 120) } // RV-007 F3
    }
    const j = await r.json().catch(() => ({}))
    if (!r.ok || !j.access_token) return { ok: false, error: 'Spotify said ' + (j.error_description || j.error || r.status) }
    cfg.accessToken = j.access_token
    cfg.expiresAt = now() + (Number(j.expires_in) || 3600) * 1000 - 60_000
    if (j.refresh_token) cfg.refreshToken = j.refresh_token
    write()
    return { ok: true }
  }

  async function callback({ code, state, error }) {
    const p = pending
    if (!p || !state || state !== p.state || now() - p.at > 10 * 60_000) return { ok: false, error: 'this sign-in is not the one undertone started (or it took over 10 minutes): start it again from the page' }
    pending = null
    if (error || !code) return { ok: false, error: 'Spotify said ' + (error || 'no code') }
    cfg.clientId = p.clientId
    return token({ grant_type: 'authorization_code', code, redirect_uri: p.redirectUri, client_id: p.clientId, code_verifier: p.verifier })
  }

  async function api(method, p, body, retried = false) {
    if (!connected()) return { ok: false, error: 'Spotify account not connected' }
    if (!cfg.accessToken || now() >= (cfg.expiresAt || 0)) {
      const t = await token({ grant_type: 'refresh_token', refresh_token: cfg.refreshToken, client_id: clientId() })
      if (!t.ok) return t
    }
    let r
    try {
      r = await fetch(API + p, { method, headers: { authorization: 'Bearer ' + cfg.accessToken, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
    } catch (err) {
      return { ok: false, error: 'Spotify did not answer: ' + String(err.message || err).slice(0, 120) }
    }
    if (r.status === 401 && !retried) { cfg.expiresAt = 0; return api(method, p, body, true) }
    if (r.status === 204) return { ok: true, status: 204, json: null }
    const j = await r.json().catch(() => null)
    if (!r.ok) {
      const why = (j && j.error && (j.error.message || j.error)) || r.status
      const hint = r.status === 404 ? ' (is Spotify open on that device?)' : r.status === 403 ? ' (playing on a device needs Premium)' : r.status === 429 ? ' (too many requests; easing off)' : ''
      return { ok: false, status: r.status, error: 'Spotify said ' + why + hint }
    }
    return { ok: true, status: r.status, json: j }
  }

  const target = () => (cfg.target && cfg.target.id ? cfg.target : null)
  function setTarget(t) {
    cfg.target = t && t.id ? { id: String(t.id).slice(0, 80), name: String(t.name || '').slice(0, 80) } : null
    write()
  }

  async function devices() {
    const r = await api('GET', '/me/player/devices')
    if (!r.ok) return r
    const list = ((r.json && r.json.devices) || []).map((d) => ({ id: d.id, name: d.name, type: d.type, active: !!d.is_active, volume: d.supports_volume === false ? null : d.volume_percent }))
    return { ok: true, devices: list }
  }

  // The chosen device's id as Spotify knows it now: ids can change, so the name finds it again
  async function deviceId() {
    const t = target()
    if (!t) return { ok: false, error: 'pick a device to play on' }
    const d = await devices()
    if (!d.ok) return d
    const hit = d.devices.find((x) => x.id === t.id) || d.devices.find((x) => x.name === t.name)
    if (!hit) return { ok: false, error: (t.name || 'that device') + ' is not showing in Spotify: open Spotify on it' }
    if (hit.id !== t.id) setTarget({ id: hit.id, name: hit.name })
    return { ok: true, id: hit.id, volume: hit.volume }
  }

  const q = (id) => '?device_id=' + encodeURIComponent(id)

  const driver = {
    name: 'connect',
    pollMs: 2000, // the Web API is rate limited; a song boundary 2 s late is fine
    async state() {
      if (!connected()) return { ok: false, error: 'Spotify account not connected' }
      const t = target()
      const r = await api('GET', '/me/player?additional_types=episode')
      if (!r.ok) return r
      const j = r.json
      // Nothing playing anywhere, or playing on another device: as far as ours goes, it's stopped
      if (!j || !j.device || (t && j.device.id !== t.id && j.device.name !== t.name)) return { ok: true, running: true, state: 'stopped', volume: null, track: '', artist: '', uri: '', position: 0, duration: 0, device: t ? t.name : '' }
      const item = j.item || {}
      return {
        ok: true, running: true,
        state: j.is_playing ? 'playing' : 'paused',
        volume: j.device.supports_volume === false ? null : j.device.volume_percent,
        track: item.name || '', artist: ((item.artists || [])[0] || {}).name || (item.show && item.show.name) || '',
        uri: item.uri || '', context: (j.context && j.context.uri) || '',
        position: (j.progress_ms || 0) / 1000, duration: (item.duration_ms || 0) / 1000,
        device: j.device.name,
      }
    },
    async play(uri) {
      const d = await deviceId()
      if (!d.ok) return d
      const kind = uri.split(':')[1]
      return api('PUT', '/me/player/play' + q(d.id), CONTEXT.has(kind) ? { context_uri: uri } : { uris: [uri] })
    },
    async pause() { const d = await deviceId(); return d.ok ? api('PUT', '/me/player/pause' + q(d.id)) : d },
    async resume() { const d = await deviceId(); return d.ok ? api('PUT', '/me/player/play' + q(d.id)) : d },
    async next() { const d = await deviceId(); return d.ok ? api('POST', '/me/player/next' + q(d.id)) : d },
    async volume(v) {
      const t = target()
      if (!t) return { ok: false, error: 'pick a device to play on' }
      return api('PUT', '/me/player/volume?volume_percent=' + Math.max(0, Math.min(100, Math.round(v))) + '&device_id=' + encodeURIComponent(t.id))
    },
  }

  // The playlist behind a track the account is playing anywhere (the Mac app names none): '' when that
  // track isn't what Spotify is playing, undefined when it can't tell
  async function contextOf(trackUri) {
    if (!connected()) return undefined
    const r = await api('GET', '/me/player')
    if (!r.ok || !r.json || !r.json.item) return r.ok ? '' : undefined
    return r.json.item.uri === trackUri ? (r.json.context && r.json.context.uri) || '' : undefined
  }

  return { contextOf, configured: () => !!clientId(), connected, clientId, target, setTarget, login, callback, devices, driver, reload: () => { cfg = read() } }
}
