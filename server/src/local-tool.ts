import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';

type Tool = 'file_task' | 'search_tasks' | 'compose_draft' | 'edit_draft' | 'open_draft';

// Exactly one call on the installed app's stdio transport. Neither tool names
// nor binaries come from HTTP. Keep message bodies out of argv and logs.
export function localTool(
  bin: string,
  name: Tool,
  args: Record<string, unknown>,
  timeoutMs = 45_000,
): Promise<string> {
  const tasks = name === 'file_task' || name === 'search_tasks';
  const app = tasks ? 'CXTasks' : 'CXMail';
  return new Promise((resolve, reject) => {
    if (!existsSync(bin)) return reject(new Error(`${app} is not installed.`));
    const child = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    let called = false;
    let settled = false;
    const finish = (error?: string, value?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.end();
      setTimeout(() => {
        if (child.exitCode === null) child.kill('SIGKILL');
      }, 2000).unref();
      if (error) reject(new Error(error));
      else resolve(value ?? '');
    };
    const timer = setTimeout(
      () => finish(`${app} did not answer within ${Math.round(timeoutMs / 1000)}s.`),
      timeoutMs,
    );
    const send = (msg: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
    child.on('error', () => finish(`Could not start ${app}.`));
    child.stdin.on('error', () => finish(`${app} closed the connection.`));
    child.on('close', () => finish(`${app} exited before answering.`));
    child.stderr.resume();
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (settled) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg?.id === 1 && !called) {
        if (!msg.result) return finish(`${app} refused to start.`);
        called = true;
        send({ method: 'notifications/initialized' });
        send({ id: 2, method: 'tools/call', params: { name, arguments: args } });
      } else if (msg?.id === 2 && called) {
        const content = msg.result?.content;
        const text = Array.isArray(content)
          ? content
              .filter((c) => c?.type === 'text')
              .map((c) => c.text)
              .join('\n')
          : '';
        if (msg.error || msg.result?.isError) {
          const reason = String(msg.error?.message || text);
          if (tasks) return finish('CXTasks refused the task: ' + reason.slice(0, 300));
          return finish(
            reason.includes('has moved on') ? 'Draft changed in CXMail.' : 'CXMail refused the request.',
          );
        }
        finish(undefined, text);
      }
    });
    send({
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'meeting-copilot', version: '1' },
      },
    });
  });
}
