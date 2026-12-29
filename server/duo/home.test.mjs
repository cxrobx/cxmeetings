import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { home, steps } from './home.mjs';

const notes = `# Call

## Action Items
- [ ] **Robin:** Send the plan to \`ops\`
- [ ] **You / Sam:** Book a room
- [ ] **Sam:** Not mine
- [x] **You:** Already done
- [ ] Nobody owns this
- [ ] **Both:** Agree on these:
  - The date
  - [ ] The **room**

## Open questions
- [ ] **You:** Not an action item
`;

test('home lists only what the notes assign to the owner', () => {
  assert.deepEqual(steps('No list here', ['robin']), []);
  assert.deepEqual(
    steps(notes, ['robin']).map((s) => [s.owner, s.mine, s.ticked]),
    [
      ['Robin', true, false],
      ['You / Sam', true, false],
      ['Sam', false, false],
      ['You', true, true],
      ['', false, false],
      ['Both', true, false],
    ],
  );
  assert.deepEqual(steps(notes, ['robin']).at(-1).parts, ['The date', 'The room']);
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
  assert.equal(list.length, 3);
  assert.equal(first.mark('../../etc', true), false);
  assert.equal(first.mark(list[0].id, true), true);
  assert.deepEqual(
    open()
      .read()
      .promises.map((p) => p.text),
    ['Book a room', 'Agree on these:'],
  );
  assert.equal(open().mark(list[0].id, false), true);
  assert.equal(open().read().promises.length, 3);
});

test('the same words owed by two people tick apart, and his own tick beats the notes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cxmeet-home-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const body = '## Action Items\n- [ ] **Robin:** Upload\n- [ ] **Sam:** Upload\n- [x] **You:** Call back\n';
  const meeting = { id: 'm', title: 'Call', startedAt: 1000, endedAt: 2000, count: 9, cards: [{ type: 'summary', body }] };
  const page = home({
    library: { list: () => [meeting], get: () => meeting },
    account: 'robin@example.invalid',
    donePath: join(dir, 'done.json'),
    now: () => 5000,
    upcoming: () => [],
    staged: () => ({ preps: [] }),
  });
  const [mine, theirs, ticked] = page.steps(meeting);
  assert.notEqual(mine.id, theirs.id);
  assert.deepEqual([mine.done, theirs.done, ticked.done], [false, false, true]);
  assert.deepEqual(page.read().promises.map((p) => p.id), [mine.id]);
  page.mark(theirs.id, true);
  page.mark(ticked.id, false);
  assert.deepEqual(page.steps(meeting).map((s) => s.done), [false, true, false]);
  assert.deepEqual(page.read().promises.map((p) => p.text), ['Upload', 'Call back']);
  // The notes come back in another order. The tick stays with its person.
  meeting.cards[0].body = '## Action Items\n- [ ] **Sam:** Upload\n- [ ] **Robin:** Upload\n';
  assert.deepEqual(page.steps(meeting).map((s) => [s.owner, s.done]), [['Sam', true], ['Robin', false]]);
});

test('a very long step is never cut through an emoji', () => {
  const [step] = steps('## Action Items\n- [ ] ' + 'x'.repeat(299) + '🎉 done\n', []);
  assert.equal(step.text, 'x'.repeat(299));
});
