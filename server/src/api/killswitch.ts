/**
 * Truthy `COPILOT_DISABLE_PAID_API` makes `isOpenAiApiAvailable` / `isAnthropicApiAvailable` false
 * and makes `createProvider()` skip cloud STT, so spend is zero and inference goes to the
 * subscription CLIs, keys kept.
 * Cost-safe testing: `COPILOT_DISABLE_PAID_API=1 ./scripts/start.sh`
 * Proof: `grep '\[api/' ~/.meeting-copilot/server.log` is empty and `grep "skipping"` shows STT
 * skipped.
 */
export function paidApiDisabled(): boolean {
  const v = (process.env.COPILOT_DISABLE_PAID_API ?? '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes' || v === 'on';
}
