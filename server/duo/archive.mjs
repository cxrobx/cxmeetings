import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isSessionId } from '../dist/session/ids.js';

const execute = promisify(execFile);
const helper = fileURLToPath(new URL('archive.py', import.meta.url));

export function archiveSync(base) {
  let running,
    note = '',
    previous = 0;
  function run(mode) {
    if (running) return running;
    if (mode === 'pull' && Date.now() - previous < 10000) return;
    previous = Date.now();
    running = execute('/usr/bin/python3', ['-B', helper, mode], { timeout: 90000 })
      .then(({ stdout }) => {
        const { conflicts, queued } = JSON.parse(stdout);
        if (mode === 'exchange')
          note = conflicts
            ? 'Sync paused for ' + conflicts + ' meetings. Check for edits on both Macs.'
            : queued
              ? queued + ' meetings waiting for your Mac.'
              : '';
      })
      .catch(() => {
        note = 'Archive unavailable. Will retry.';
      })
      .finally(() => {
        running = undefined;
      });
    return running;
  }
  const timer = setInterval(() => run('exchange'), 60000);
  timer.unref();
  return {
    status: () => note,
    pull: () => run('pull'),
    saved(id) {
      if (!isSessionId(id)) return;
      writeFileSync(join(base, 'duo-sessions', id, '.desktop'), '');
      void run('exchange');
    },
    close: () => clearInterval(timer),
  };
}
