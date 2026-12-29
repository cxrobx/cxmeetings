import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { home, promises } from './home.mjs';

const notes = `# Call

## Action Items
- [ ] **Robin:** Send the plan to \`ops\`
- [ ] **You / Sam:** Book a room
- [ ] **Sam:** Not mine
- [x] **You:** Already done
- [ ] Nobody owns this

## Open questions
- [ ] **You:** Not an action item
`;

test('home lists only what the notes assign to the owner', () => {
  assert.deepEqual(promises(notes, ['robin']), ['Send the plan to ops', 'Book a room']);
  assert.deepEqual(promises('No list here', ['robin']), []);
});

test('a finished promise stays finished across restarts and can be reopened', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cxmeet-home-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const meeting = { id: 'm', title: 'Call', startedAt: 1000, endedAt: 2000, count: 9 };
  const open = () =>
    home({
      library: { list: () => [meeting], get: () => ({ cards: [{ type: 'summary', body: notes }] }) },
      account: 'robin@example.invalid',
      donePath: join(dir, 'done.json'),
      now: () => 5000,
      upcoming: () => {
        throw Error('No calendar');
      },
      staged: () => ({ preps: [] }),
    });
  const first = open();
  const { promises: list, upcoming } = first.read();
  assert.deepEqual(upcoming, []);
  assert.equal(list.length, 2);
  assert.equal(first.mark('../../etc', true), false);
  assert.equal(first.mark(list[0].id, true), true);
  assert.deepEqual(
    open()
      .read()
      .promises.map((p) => p.text),
    ['Book a room'],
  );
  assert.equal(open().mark(list[0].id, false), true);
  assert.equal(open().read().promises.length, 2);
});
