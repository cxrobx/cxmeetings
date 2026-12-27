import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { TranscriptionService } from '../dist/transcription/index.js';
import { TranscriptDedup } from '../dist/transcription/dedup.js';
import { CoachMonitor } from '../dist/intelligence/coach.js';
import { disposeAllWarmSessions } from '../dist/persistent-claude.js';

// Keep the model warm locally. The child accepts one bounded Opus clip per
// line. The coach sees text only, and only in response to an explicit ask.
export async function engine() {
  const worker = spawn(
    join(homedir(), '.local/share/uv/tools/parakeet-mlx/bin/python'),
    ['-B', fileURLToPath(new URL('./transcribe.py', import.meta.url))],
    {
      env: { PATH: process.env.PATH, HOME: homedir(), HF_HUB_OFFLINE: '1' },
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  );
  const lines = createInterface({ input: worker.stdout });
  const iterator = lines[Symbol.asyncIterator]();
  worker.on('error', () => lines.close());
  worker.stdin.on('error', () => lines.close());
  const next = async () => {
    const timer = setTimeout(() => worker.kill(), 25000);
    let line;
    try {
      line = (await iterator.next()).value;
    } finally {
      clearTimeout(timer);
    }
    if (!line) throw Error('Speech worker stopped');
    const result = JSON.parse(line);
    if (result.error) throw Error('Invalid audio');
    return result;
  };
  let coach = new CoachMonitor();
  const close = () => {
    worker.kill();
    coach.cancelAsk();
    if (process.env.COPILOT_HOST_MODE !== 'duo') disposeAllWarmSessions();
  };
  try {
    if (!(await next()).ready) throw Error('Model not ready');
  } catch (e) {
    close();
    throw e;
  }
  let level = 0;
  const transcriber = new TranscriptionService({
    getInfo: () => ({ mode: 'parakeet' }),
    async transcribe(data) {
      const output = next();
      worker.stdin.write(data.toString('base64') + '\n');
      const { text, peak } = await output;
      level = peak;
      return { text };
    },
  });
  const dedup = new TranscriptDedup();
  return {
    close,
    reset() {
      coach.cancelAsk();
      if (process.env.COPILOT_HOST_MODE !== 'duo') disposeAllWarmSessions();
      coach = new CoachMonitor();
      dedup.reset();
    },
    async process(clip) {
      if (
        !Array.isArray(clip.data) ||
        clip.data.length > 120000 ||
        !clip.data.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)
      )
        throw Error('Invalid audio');
      const r = await transcriber.transcribeChunk(Buffer.from(clip.data), 'meeting');
      return { text: dedup.dedup(clip.id, r.text, r.timestamp), level };
    },
    async suggest(text) {
      const answer = await coach.askNow(
        'Suggest a useful next question. This is mixed meeting audio. No speaker is identified as me.',
        {
          transcriptProvider: () => '[Meeting] ' + text,
          wordCountProvider: () => text.split(/\s+/).length,
        },
      );
      return answer?.phrasing || 'No suggestion yet. Try after another question.';
    },
  };
}
