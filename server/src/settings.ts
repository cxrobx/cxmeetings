import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { duoHost } from './session/root.js';

/**
 * User-tunable server settings, persisted to ~/.meeting-copilot/settings.json.
 *
 * Precedence per field: settings.json > env var (back-compat) > default.
 * Values are clamped on load AND on update so a hand-edited file can't put
 * the pipeline into a degenerate state (e.g. 0ms eval cadence).
 */
export interface CopilotSettings {
  /** Base intelligence eval cadence (backoff = 2× this). */
  evalCadenceMs: number;
  /** How long an unactioned suggestion lives before auto-expiring. */
  suggestionTtlMs: number;
  /** Whether live monitors start enabled on each new session. */
  monitorDefaults: { coach: boolean; factcheck: boolean };
  /** Session retention window in days. */
  retentionDays: number;
  /** Auto-write meeting summaries to ~/Documents/CX/Meetings. */
  summaryAutoWrite: boolean;
  /**
   * Wear the Obsidian vault's appearance, as Onyx does — the palette Onyx
   * derives from the vault's theme, taken from its /api/vault-look. Off, or with
   * no palette to be had, the dashboard wears its own CX family tokens.
   */
  matchVaultAppearance: boolean;
  /**
   * Show the dashboard's filter bar over the cards (chips for All, Unread and
   * each card type). Off by default: the rows and the focus level are the
   * main way to keep the middle column quiet; the bar is opt-in.
   */
  showFilterBar: boolean;
  /**
   * Who the user is, for meeting prep's "where do we overlap" research. Empty
   * means the built-in profile in prep/agent.ts — kept empty by default so a
   * save never freezes that default into settings.json.
   */
  aboutMe: string;
}

// Computed per call so tests can point COPILOT_SETTINGS_DIR at a temp dir.
function settingsDir(): string {
  return process.env.COPILOT_SETTINGS_DIR ?? join(homedir(), '.meeting-copilot');
}
function settingsPath(): string {
  return join(settingsDir(), 'settings.json');
}

const ABOUT_ME_MAX_CHARS = 2_000;

const CLAMPS = {
  evalCadenceMs: { min: 10_000, max: 60_000 },
  suggestionTtlMs: { min: 30_000, max: 300_000 },
  retentionDays: { min: 7, max: 3650 },
} as const;

function clamp(value: number, range: { min: number; max: number }): number {
  return Math.min(range.max, Math.max(range.min, value));
}

function envNumber(name: string): number | undefined {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? raw : undefined;
}

function defaults(): CopilotSettings {
  return {
    evalCadenceMs: envNumber('EVAL_CADENCE_MS') ?? 15_000,
    suggestionTtlMs: envNumber('SUGGESTION_TTL_MS') ?? 60_000,
    // Coach is the primary in-meeting product loop. Fact-check remains opt-in
    // because it can invoke web verification and is materially more expensive.
    monitorDefaults: { coach: true, factcheck: false },
    // The mini is where meetings are kept, so nothing ages out of it by default.
    retentionDays: envNumber('RETENTION_DAYS') ?? (duoHost ? CLAMPS.retentionDays.max : 90),
    summaryAutoWrite: true,
    matchVaultAppearance: true,
    showFilterBar: false,
    aboutMe: '',
  };
}

function sanitize(raw: Partial<CopilotSettings>): CopilotSettings {
  const base = defaults();
  const merged: CopilotSettings = {
    evalCadenceMs:
      typeof raw.evalCadenceMs === 'number' && Number.isFinite(raw.evalCadenceMs)
        ? clamp(Math.round(raw.evalCadenceMs), CLAMPS.evalCadenceMs)
        : base.evalCadenceMs,
    suggestionTtlMs:
      typeof raw.suggestionTtlMs === 'number' && Number.isFinite(raw.suggestionTtlMs)
        ? clamp(Math.round(raw.suggestionTtlMs), CLAMPS.suggestionTtlMs)
        : base.suggestionTtlMs,
    monitorDefaults: {
      coach: typeof raw.monitorDefaults?.coach === 'boolean' ? raw.monitorDefaults.coach : base.monitorDefaults.coach,
      factcheck:
        typeof raw.monitorDefaults?.factcheck === 'boolean'
          ? raw.monitorDefaults.factcheck
          : base.monitorDefaults.factcheck,
    },
    retentionDays:
      typeof raw.retentionDays === 'number' && Number.isFinite(raw.retentionDays)
        ? clamp(Math.round(raw.retentionDays), CLAMPS.retentionDays)
        : base.retentionDays,
    summaryAutoWrite: typeof raw.summaryAutoWrite === 'boolean' ? raw.summaryAutoWrite : base.summaryAutoWrite,
    matchVaultAppearance:
      typeof raw.matchVaultAppearance === 'boolean' ? raw.matchVaultAppearance : base.matchVaultAppearance,
    showFilterBar: typeof raw.showFilterBar === 'boolean' ? raw.showFilterBar : base.showFilterBar,
    aboutMe: typeof raw.aboutMe === 'string' ? raw.aboutMe.trim().slice(0, ABOUT_ME_MAX_CHARS) : base.aboutMe,
  };
  return merged;
}

let cached: CopilotSettings | null = null;
let warnedOnce = false;

/** Effective settings (file > env > defaults). Loaded once, cached. */
export function getSettings(): CopilotSettings {
  if (cached) return cached;
  let raw: Partial<CopilotSettings> = {};
  try {
    if (existsSync(settingsPath())) {
      raw = JSON.parse(readFileSync(settingsPath(), 'utf-8'));
    }
  } catch (err) {
    if (!warnedOnce) {
      warnedOnce = true;
      console.warn(
        `[Settings] Could not parse ${settingsPath()} — using defaults (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }
  cached = sanitize(raw);
  return cached;
}

/**
 * Merge, clamp, persist, and return the new effective settings. Atomic write
 * (tmp + rename) so a crash mid-write can't corrupt the file.
 */
export function updateSettings(partial: Partial<CopilotSettings>): CopilotSettings {
  const next = sanitize({
    ...getSettings(),
    ...partial,
    monitorDefaults: { ...getSettings().monitorDefaults, ...(partial.monitorDefaults ?? {}) },
  });
  cached = next;
  try {
    if (!existsSync(settingsDir())) mkdirSync(settingsDir(), { recursive: true });
    const tmp = `${settingsPath()}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, ...next }, null, 2), 'utf-8');
    renameSync(tmp, settingsPath());
  } catch (err) {
    console.warn(`[Settings] Persist failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  return next;
}

/** Test hook — drop the cache so the next getSettings() re-reads disk/env. */
export function _resetSettingsCache(): void {
  cached = null;
}
