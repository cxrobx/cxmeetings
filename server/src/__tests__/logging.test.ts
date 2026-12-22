import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOG_FILE } from '../logging.js';

describe('server log', () => {
  it('tests never write to the app\'s own log', () => {
    // Fake "spend limit" failures from the suite once sat in the real
    // server.log looking exactly like a live outage.
    expect(LOG_FILE.startsWith(join(homedir(), '.meeting-copilot'))).toBe(false);
  });
});
