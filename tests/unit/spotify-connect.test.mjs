import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createConnect } from '../../bridge/spotify-connect.mjs'
import { createSpotify, DUCK } from '../../bridge/spotify.mjs'

const CLIENT = 'a'.repeat(32)
const REDIRECT = 'http://127.0.0.1:4747/spotify/callback'
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ut-conn-')), 'spotify.json')

// Spotify's accounts service and Web API in a box. `devices` and `player` are what it reports; every call is kept
function fakeSpotify(o = {}) {
  const sp = {
    calls: [], tokens: 0,
    devices: [{ id: 'ps5-1', name: 'PS5', type: 'GameConsole', is_active: true, supports_volume: true, volume_percent: 70 }],
    player: { is_playing: true, progress_ms: 10_000, device: { id: 'ps5-1', name: 'PS5', supports_volume: true, volume_percent: 70 }, item: { name: 'Song', uri: 'spotify:track:2fed1yXI1clOEddfGyKyH2', duration_ms: 200_000, artists: [{ name: 'Band' }] }, context: { uri: 'spotify:playlist:0vvXsWCC9xrXsKd4FyS8kM' } },
    ...o,
  }
  sp.fetch = async (url, init = {}) => {
    const u = new URL(url)
    const body = init.body ? String(init.body) : ''
    sp.calls.push({ method: init.method || 'GET', path: u.pathname + u.search, body, auth: (init.headers || {}).authorization })
    const json = (status, j) => ({ ok: status < 300, status, json: async () => j })
    if (u.pathname === '/api/token') {
      sp.tokens += 1
      const p = new URLSearchParams(body)
      if (p.get('grant_type') === 'authorization_code' && p.get('code') === 'good') return json(200, { access_token: 'acc-1', refresh_token: 'ref-1', expires_in: 3600 })
      if (p.get('grant_type') === 'refresh_token' && p.get('refresh_token') === 'ref-1') return json(200, { access_token: 'acc-' + (sp.tokens + 1), expires_in: 3600 })
      return json(400, { error: 'invalid_grant' })
    }
    if (u.pathname === '/v1/me/player/devices') return json(200, { devices: sp.devices })
    if (u.pathname === '/v1/me/player' && (init.method || 'GET') === 'GET') return sp.player ? json(200, sp.player) : { ok: true, status: 204, json: async () => null }
    if (u.pathname.startsWith('/v1/me/player/volume')) {
      sp.player.device.volume_percent = Number(u.searchParams.get('volume_percent'))
      return { ok: true, status: 204, json: async () => null }
    }
    if (u.pathname.startsWith('/v1/me/player')) return { ok: true, status: 204, json: async () => null }
    return json(404, { error: { message: 'not found' } })
  }
  return sp
}

async function connected(sp, file = tmpFile(), now = () => 0) {
  const c = createConnect({ file, fetch: sp.fetch, now })
  const { url } = c.login({ clientId: CLIENT, redirectUri: REDIRECT })
  const state = new URL(url).searchParams.get('state')
  assert.deepEqual(await c.callback({ code: 'good', state }), { ok: true })
  return { c, file }
}

test('sign-in is PKCE with only the playback scopes, and a sign-in undertone did not start is turned away', async () => {
  const sp = fakeSpotify()
  const c = createConnect({ file: tmpFile(), fetch: sp.fetch })
  assert.equal(c.login({ clientId: 'short', redirectUri: REDIRECT }).ok, false)
  const { url } = c.login({ clientId: CLIENT, redirectUri: REDIRECT })
  const q = new URL(url).searchParams
  assert.equal(new URL(url).origin, 'https://accounts.spotify.com')
  assert.equal(q.get('code_challenge_method'), 'S256')
  assert.equal(q.get('scope'), 'user-read-playback-state user-modify-playback-state')
  assert.equal(q.get('redirect_uri'), REDIRECT)
  assert.equal(q.get('client_secret'), null)
  assert.equal((await c.callback({ code: 'good', state: 'forged' })).ok, false)
  assert.equal(sp.tokens, 0, 'nothing exchanged for a forged state')
  // The verifier sent with the code matches the challenge sent with the sign-in
  assert.equal((await c.callback({ code: 'good', state: q.get('state') })).ok, true)
  const sent = new URLSearchParams(sp.calls.find((x) => x.path === '/api/token').body)
  const challenge = crypto.createHash('sha256').update(sent.get('code_verifier')).digest('base64url')
  assert.equal(challenge, q.get('code_challenge'))
  assert.equal(c.connected(), true)
})

test('the tokens are kept readable by you only, and refreshed when they run out', async () => {
  const sp = fakeSpotify()
  let t = 0
  const { c, file } = await connected(sp, tmpFile(), () => t)
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  c.setTarget({ id: 'ps5-1', name: 'PS5' })
  await c.driver.state()
  assert.equal(sp.tokens, 1)
  t = 3600 * 1000 // past expiry
  await c.driver.state()
  assert.equal(sp.tokens, 2, 'refreshed once')
  assert.match(sp.calls.at(-1).auth, /^Bearer acc-/)
})

test('on the PS5: a playlist plays as its context, a track as itself, and a device whose id changed is found by name', async () => {
  const sp = fakeSpotify()
  const { c } = await connected(sp)
  c.setTarget({ id: 'ps5-old', name: 'PS5' })
  assert.deepEqual((await c.driver.play('spotify:playlist:37i9dQZF1DX0SM0LYsmbMT')).ok, true)
  const play = sp.calls.find((x) => x.method === 'PUT' && x.path.startsWith('/v1/me/player/play'))
  assert.equal(play.path, '/v1/me/player/play?device_id=ps5-1')
  assert.deepEqual(JSON.parse(play.body), { context_uri: 'spotify:playlist:37i9dQZF1DX0SM0LYsmbMT' })
  assert.equal(c.target().id, 'ps5-1')
  await c.driver.play('spotify:track:2fed1yXI1clOEddfGyKyH2')
  assert.deepEqual(JSON.parse(sp.calls.filter((x) => x.path.startsWith('/v1/me/player/play')).at(-1).body), { uris: ['spotify:track:2fed1yXI1clOEddfGyKyH2'] })

  sp.devices = []
  const r = await c.driver.play('spotify:playlist:37i9dQZF1DX0SM0LYsmbMT')
  assert.equal(r.ok, false)
  assert.match(r.error, /PS5 is not showing in Spotify: open Spotify on it/)
})

test('music playing on another device counts as stopped on ours; nothing playing anywhere too', async () => {
  const sp = fakeSpotify()
  const { c } = await connected(sp)
  c.setTarget({ id: 'ps5-1', name: 'PS5' })
  assert.equal((await c.driver.state()).state, 'playing')
  sp.player.device = { id: 'phone', name: 'Phone', volume_percent: 50 }
  assert.equal((await c.driver.state()).state, 'stopped')
  sp.player = null
  assert.equal((await c.driver.state()).state, 'stopped')
})

test('a duck on the PS5 goes through Connect volume and back; a device that takes no volume is left alone', async () => {
  const sp = fakeSpotify()
  const { c } = await connected(sp)
  c.setTarget({ id: 'ps5-1', name: 'PS5' })
  const jobs = []
  const timers = { setTimeout: (f) => (jobs.push(f), jobs.length), clearTimeout() {}, setInterval: (f) => (jobs.push(f), jobs.length), clearInterval() {} }
  const s = createSpotify({ driver: c.driver, timers, now: () => 0 })
  assert.deepEqual(await s.duck({ hold: 2 }), { ok: true, ducked: true })
  assert.equal(sp.player.device.volume_percent, Math.round(70 * DUCK))
  await s.restore()
  assert.equal(sp.player.device.volume_percent, 70)

  sp.player.device.supports_volume = false
  const before = sp.calls.filter((x) => x.path.startsWith('/v1/me/player/volume')).length
  assert.deepEqual(await s.duck({ hold: 2 }), { ok: true, ducked: false })
  assert.equal(sp.calls.filter((x) => x.path.startsWith('/v1/me/player/volume')).length, before)
})

test('not connected, it says so and calls nothing', async () => {
  const sp = fakeSpotify()
  const c = createConnect({ file: tmpFile(), fetch: sp.fetch })
  assert.match((await c.driver.state()).error, /not connected/)
  assert.match((await c.devices()).error, /not connected/)
  assert.equal(sp.calls.length, 0)
})
