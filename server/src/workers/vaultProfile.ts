import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

/**
 * Parts of note naming true of one person's vault only, read from
 * ~/.meeting-copilot/vault-profile.json (COPILOT_SETTINGS_DIR moves it); missing or malformed
 * means an empty profile.
 *   {"selfNames": ["alex", "alex doe"], "categoryByContent": [{ "code": "BD", "keywords":
 *   ["business development", "biz dev"] }], "recorderDir": "/Users/alex/Documents/Recordings"}
 * `categoryByContent` is whole-token over title + attendees, first hit wins, so specific codes go
 * first. It is not in settings.json because a settings save drops unknown fields.
 */
export interface VaultProfile {
  selfNames: Set<string>;
  categoryByContent: Array<[string, string[]]>;
  recorderDir?: string;
}

const BUILT_IN_SELF_NAMES = ['me', 'self'];

function profilePath(): string {
  const dir = process.env.COPILOT_SETTINGS_DIR ?? join(homedir(), '.meeting-copilot');
  return join(dir, 'vault-profile.json');
}

const cleanList = (v: unknown): string[] =>
  Array.isArray(v)
    ? v
        .filter((s): s is string => typeof s === 'string')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    : [];

/** Validate a raw profile. Never throws; malformed entries are dropped. */
export function normaliseVaultProfile(raw: unknown): VaultProfile {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const categoryByContent: Array<[string, string[]]> = [];
  for (const entry of Array.isArray(src.categoryByContent) ? src.categoryByContent : []) {
    if (!entry || typeof entry !== 'object') continue;
    const { code, keywords } = entry as { code?: unknown; keywords?: unknown };
    const cleanCode = typeof code === 'string' ? code.trim() : '';
    const cleanKeywords = cleanList(keywords);
    if (cleanCode && cleanKeywords.length) categoryByContent.push([cleanCode, cleanKeywords]);
  }
  return {
    selfNames: new Set([...BUILT_IN_SELF_NAMES, ...cleanList(src.selfNames)]),
    categoryByContent,
    recorderDir: typeof src.recorderDir === 'string' && src.recorderDir.trim() ? src.recorderDir.trim() : undefined,
  };
}

let cached: VaultProfile | null = null;
let warnedOnce = false;

/** The profile from disk, read once and cached. */
export function getVaultProfile(): VaultProfile {
  if (cached) return cached;
  let raw: unknown = {};
  try {
    if (existsSync(profilePath())) raw = JSON.parse(readFileSync(profilePath(), 'utf-8'));
  } catch (err) {
    if (!warnedOnce) {
      warnedOnce = true;
      console.warn(
        `[VaultProfile] Could not parse ${profilePath()} — naming without one (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }
  cached = normaliseVaultProfile(raw);
  return cached;
}

/** Test hook: set a profile directly, or pass null to re-read disk next time. */
export function _setVaultProfileForTests(raw: unknown | null): void {
  cached = raw === null ? null : normaliseVaultProfile(raw);
}
