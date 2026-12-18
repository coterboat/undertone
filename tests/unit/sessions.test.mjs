import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSessions } from '../../bridge/sessions.mjs'

function appDir(records) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ut-sess-'))
  const dir = path.join(root, 'acct', 'org')
  fs.mkdirSync(dir, { recursive: true })
  for (const r of records) fs.writeFileSync(path.join(dir, r.sessionId + '.json'), JSON.stringify(r))
  return root
}

test('a lane finds its session in the Claude app, by any CLI id it ran as', () => {
  const root = appDir([
    { sessionId: 'local_aaaa-1', cliSessionId: '09a05186-b84c-4fb2-b775-f68cd7fbeec2', title: 'Undertone', lastActivityAt: 5 },
    { sessionId: 'local_bbbb-2', cliSessionId: '11111111-0000', lastAssistantCliSessionId: '22222222-0000', title: 'Jobs', lastActivityAt: 9 },
    { sessionId: 'local_gone-3', cliSessionId: '33333333-0000', isArchived: true },
    { sessionId: 'not-local', cliSessionId: '44444444-0000' },
  ])
  const s = createSessions({ root })
  assert.deepEqual(s.find('09a05186'), { local: 'local_aaaa-1', title: 'Undertone' })
  assert.equal(s.link('22222222'), 'claude://code/continue?session=local_bbbb-2')
  assert.equal(s.find('33333333'), null, 'archived')
  assert.equal(s.find('44444444'), null, 'not an app id')
  assert.equal(s.link('nope!!'), 'claude://code/needs-input', 'unknown: the app\'s waiting list')
  assert.equal(s.find('../../etc'), null)
})

test('a session started after the last look is found on the next miss, not before 30 s', () => {
  const root = appDir([])
  let t = 0
  const s = createSessions({ root, now: () => (t ? Date.now() + t : Date.now()) })
  assert.equal(s.find('55555555'), null)
  fs.writeFileSync(path.join(root, 'acct', 'org', 'local_new.json'), JSON.stringify({ sessionId: 'local_new', cliSessionId: '55555555-0000' }))
  assert.equal(s.find('55555555'), null, 'cached miss')
  t = 31_000
  assert.equal(s.find('55555555').local, 'local_new')
})
