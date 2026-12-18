import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTiers, isSubsession, subByName } from '../../bridge/tiers.mjs'

test('a name that says director is top, one that says lane is a subsession, whatever the worktree', () => {
  assert.equal(subByName('JNM director: go-live for Fri 12-04'), false)
  assert.equal(subByName('Lane BO3: back office to Debbie\'s Looms'), true)
  assert.equal(subByName('JNM lane NI: ingest every Juvo job nationwide'), true)
  assert.equal(subByName('Undertone Spotify/YouTube integration'), null)
  assert.equal(isSubsession({ label: 'jobsnearme · lane-x' }, { name: 'JNM director', worktree: 'dir-wt' }), false)
  assert.equal(isSubsession({ label: 'jobsnearme' }, { name: 'Lane OC: One Juvo', worktree: '' }), true)
})

test('otherwise a session in a worktree is a subsession; with no live file the label says so', () => {
  assert.equal(isSubsession({ label: 'jobsnearme · desk-alerts' }, { name: 'Desk: alerts', worktree: 'desk-alerts' }), true)
  assert.equal(isSubsession({ label: 'jobsnearme' }, { name: 'Map API costs spike', worktree: '' }), false)
  assert.equal(isSubsession({ label: 'undertone · spotify' }, null), true)
  assert.equal(isSubsession({ label: 'undertone' }, null), false)
})

test('it reads coter-kit\'s live files by the session id\'s first 8 characters, former ids too, and rereads after 30 s', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ut-live-'))
  const day = path.join(root, '2026-12-17')
  fs.mkdirSync(day)
  const write = (id, j) => fs.writeFileSync(path.join(day, id + '.json'), JSON.stringify({ id, ...j }))
  write('aaaaaaaa-1111', { name: 'JNM director: go-live', worktree: '' })
  write('bbbbbbbb-2222', { name: 'Fix the map', worktree: 'maps-ci', former_ids: ['cccccccc-3333'] })
  fs.writeFileSync(path.join(day, 'broken.json'), '{')
  let t = 0
  const tiers = createTiers({ root, now: () => t })
  assert.equal(tiers.isSub({ lane: 'aaaaaaaa', label: 'jobsnearme · whatever' }), false)
  assert.equal(tiers.isSub({ lane: 'bbbbbbbb', label: 'jobsnearme' }), true)
  assert.equal(tiers.isSub({ lane: 'cccccccc', label: 'jobsnearme' }), true)
  write('dddddddd-4444', { name: 'Lane Z', worktree: '' })
  assert.equal(tiers.isSub({ lane: 'dddddddd', label: 'jobsnearme' }), false, 'not read yet')
  t = 31_000
  assert.equal(tiers.isSub({ lane: 'dddddddd', label: 'jobsnearme' }), true)
  assert.equal(createTiers({ root: path.join(root, 'none') }).isSub({ lane: 'x', label: 'a · b' }), true)
})
