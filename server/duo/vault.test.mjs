import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SessionStore } from '../dist/session/store.js';

function setup(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cxmeet-vault-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const meetings = join(home, 'Documents/CX/Meetings');
  const recordings = join(home, 'Documents/CXNotesRecordings/recordings');
  const base = join(home, '.meeting-copilot');
  for (const dir of [meetings, recordings, base]) mkdirSync(dir, { recursive: true });
  function send(body) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./vault-helper.mjs', import.meta.url))], {
      env: { HOME: home, PATH: '/usr/bin:/bin' },
      input: JSON.stringify(body),
      encoding: 'utf8',
      timeout: 9000,
    });
    assert.ifError(result.error);
    assert.equal(result.stderr, '');
    if (result.status === 0) return JSON.parse(result.stdout);
    assert.equal(result.stdout, '');
    assert.equal(result.status, 1);
    return null;
  }
  return { home, meetings, recordings, base, send };
}

test('prep and history return related markdown excerpts only', (t) => {
  const { home, meetings, send } = setup(t);
  assert.equal(send({ op: 'check' }), true);
  const body = '## Participants\n- Alex Rivera\n\nWe agreed to ship the prototype on Friday.';
  writeFileSync(join(meetings, 'Alex Rivera.md'), body);
  writeFileSync(join(meetings, 'Drew Cole.md'), 'Unrelated');
  writeFileSync(join(home, 'outside.md'), 'Private');
  symlinkSync(join(home, 'outside.md'), join(meetings, 'Alex Rivera link.md'));
  const people = [{ name: 'Alex Rivera', email: null, domain: null }];
  assert.deepEqual(send({ op: 'prep', people }), [{ file: 'Alex Rivera.md', excerpt: body }]);
  const meeting = { title: 'Release', attendees: 'Alex Rivera', startedAt: Date.now() + 1000 };
  const refs = send({ op: 'history', meeting });
  assert.equal(refs.length, 1);
  assert.equal(refs[0].quote, 'We agreed to ship the prototype on Friday.');
  assert.equal(send({ op: 'prep', people, path: home }), null);
  assert.equal(send({ op: 'other' }), null);
});

test('only the active end-of-call summary can file, with collision and retry protection', (t) => {
  const { home, meetings, recordings, base, send } = setup(t);
  const store = new SessionStore(undefined, join(base, 'duo-sessions'));
  const { startedAt, id } = store.createSession('Build / demo', [], '', 'Alex Rivera');
  const endedAt = startedAt + 60000;
  const request = { op: 'file', id, endedAt, markdown: '## Summary\nBuild the prototype.' };
  const action = {
    type: 'summary', title: 'Final', description: 'Final', triggerQuote: '',
    createdAt: endedAt, state: 'running',
    params: { scope: 'full', sessionId: id, startedAt, endedAt, transcript: 'word '.repeat(120) },
  };
  try {
    store.addAction({ ...action, id: randomUUID(), params: { ...action.params, vaultNote: false } });
    assert.equal(send(request), null);
    store.addAction({ ...action, id: randomUUID(), params: { ...action.params, vaultNote: true } });
    assert.equal(send({ ...request, endedAt: endedAt + 1 }), null);
    assert.equal(send({ ...request, path: home }), null);
    writeFileSync(join(base, 'settings.json'), '{"summaryAutoWrite":false}');
    assert.match(send(request).skipped, /off/);
    writeFileSync(join(base, 'settings.json'), '{"summaryAutoWrite":true}');
    const outside = join(home, 'other.md');
    const date = new Date(startedAt).toLocaleDateString('en-US', {
      month: '2-digit', day: '2-digit', year: '2-digit',
    }).replaceAll('/', '.');
    writeFileSync(outside, '---\ncopilot_session: ' + id + '\n---\nExisting file');
    symlinkSync(outside, join(meetings, 'Alex ' + date + '.md'));
    const { filePath } = send(request);
    assert.equal(filePath, join(meetings, 'Alex ' + date + ' 2.md'));
    assert.match(readFileSync(filePath, 'utf8'), /Build the prototype/);
    assert.match(readFileSync(outside, 'utf8'), /Existing file/);
    assert.equal(send(request).filePath, filePath);
    assert.equal(readdirSync(meetings).length, 2);
    const recording = join(recordings, '2020-01-01_00-00-00_session');
    mkdirSync(recording);
    writeFileSync(join(recording, 'manifest.json'), JSON.stringify({ startTime: startedAt, endTime: endedAt }));
    assert.match(send(request).skipped, /CXNotes/);
    store.updateState('ended');
    assert.equal(send(request), null);
  } finally {
    store.close();
  }
});
