import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { PrepPerson, PrepVaultNote } from '../prep/gather.js';
import type { Reference } from '../prep/history.js';
import type { Meeting } from '../session/follow-up.js';
import { duoHost } from '../session/root.js';
import type { NoteOutcome } from '../workers/vault-note.js';

// The mini's launch agent never touches Documents. Pass one bounded JSON
// request over stdin, using only this helper's identity and pinned host key.
const key = join(homedir(), '.ssh', 'cxmeetings-vault-loopback');
const hosts = key + '.hosts';
type Request =
  | { op: 'check' }
  | { op: 'prep'; people: PrepPerson[] }
  | { op: 'history'; meeting: Pick<Meeting, 'title' | 'startedAt' | 'attendees'> }
  | { op: 'file'; id: string; endedAt: number; markdown: string };

async function request<T>(body: Request): Promise<T | undefined> {
  if (!duoHost || !existsSync(key) || !existsSync(hosts)) return;
  const input = JSON.stringify(body);
  if (Buffer.byteLength(input) > 512 * 1024) return;
  return new Promise((resolve) => {
    const args = [
      '-T', '-F', '/dev/null', '-i', key, '-oBatchMode=yes', '-oIdentitiesOnly=yes',
      '-oIdentityAgent=none', '-oClearAllForwardings=yes', '-oConnectTimeout=3',
      '-oStrictHostKeyChecking=yes', '-oHostKeyAlgorithms=ssh-ed25519',
      '-oGlobalKnownHostsFile=/dev/null', '-oUserKnownHostsFile=' + hosts,
      '127.0.0.1', 'cxmeetings-vault',
    ];
    const ssh = execFile('/usr/bin/ssh', args, { timeout: 8000, maxBuffer: 128 * 1024 }, (err, stdout) => {
      if (err) return resolve(undefined);
      try {
        resolve(JSON.parse(stdout));
      } catch {
        resolve(undefined);
      }
    });
    ssh.stdin?.on('error', () => resolve(undefined));
    ssh.stdin?.end(input);
  });
}

export async function vaultReady(): Promise<boolean> {
  return (await request<boolean>({ op: 'check' })) === true;
}

export async function vaultPrep(people: PrepPerson[]): Promise<PrepVaultNote[]> {
  if (!people.length) return [];
  return (await request<PrepVaultNote[]>({ op: 'prep', people: people.slice(0, 100) })) ?? [];
}

export async function vaultHistory({ title, attendees, startedAt }: Meeting): Promise<Reference[]> {
  return (await request<Reference[]>({ op: 'history', meeting: { title, attendees, startedAt } })) ?? [];
}

export async function fileDuoNote(id: string, endedAt: number, markdown: string): Promise<NoteOutcome> {
  return (await request<NoteOutcome>({ op: 'file', id, endedAt, markdown })) ??
    { skipped: 'the mini could not confirm vault filing. The summary is saved in CXMeetings' };
}
