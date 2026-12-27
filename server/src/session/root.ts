import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// The mini receives the laptop's sessions over Syncthing. Even a read-only
// SQLite connection can create WAL sidecars there. Every desktop consumer,
// including cleanup, must agree on the same writable root.
export const duoHost = process.env.COPILOT_HOST_MODE === 'duo';
export function sessionsRoot(home = homedir()): string {
  return join(home, '.meeting-copilot', duoHost ? 'duo-sessions' : 'sessions');
}

// A launch agent on the headless mini must not block on a Documents prompt.
export function directFileAllowed(path: string): boolean {
  if (!duoHost) return true;
  const file = resolve(path);
  const documents = join(homedir(), 'Documents');
  return file !== documents && !file.startsWith(documents + '/');
}
