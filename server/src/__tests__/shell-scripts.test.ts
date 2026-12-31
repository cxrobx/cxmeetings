import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// macOS /bin/bash 3.2 reads a variable name into a following multibyte character ("$VERSION…");
// under `set -u` it aborts, and with an EXIT trap exits 0, reading as success.
// Write ${VERSION}… instead.
const SCRIPTS_DIR = fileURLToPath(new URL('../../../scripts', import.meta.url));
const UNBRACED_BEFORE_NON_ASCII = /\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/;

describe('shell scripts', () => {
  const scripts = readdirSync(SCRIPTS_DIR).filter((name) => name.endsWith('.sh'));

  it('finds the scripts', () => {
    expect(scripts).toContain('ship.sh');
    expect(scripts).toContain('release.sh');
  });

  it.each(scripts)('%s never puts an unbraced $VAR right before a non-ASCII character', (name) => {
    const offending = readFileSync(join(SCRIPTS_DIR, name), 'utf8')
      .split('\n')
      .map((line, index) => ({ line: index + 1, text: line }))
      .filter(({ text }) => !text.trimStart().startsWith('#') && UNBRACED_BEFORE_NON_ASCII.test(text));
    expect(offending).toEqual([]);
  });
});
