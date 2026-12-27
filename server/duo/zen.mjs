// Only the tab opened for this call is controlled. Use the
// installed Zen MCP's own SDK so the client needs no extra extension or npm install.
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';

export async function connectZen() {
  const entry = join(homedir(), 'Projects/zen-mcp/server/dist/index.js');
  const resolve = createRequire(entry).resolve;
  const { Client } = await import(resolve('@modelcontextprotocol/sdk/client/index.js'));
  const { StdioClientTransport } = await import(resolve('@modelcontextprotocol/sdk/client/stdio.js'));
  const client = new Client({ name: 'cxmeetings-duo', version: '1' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [entry],
      stderr: 'ignore',
      env: { ZEN_MCP_NAV_MEMORY: '0', HOME: homedir() },
    }),
  );
  const { tools } = await client.listTools();
  const call = async (name, args) => {
    const schema = tools.find((t) => t.name === name)?.inputSchema;
    if (!schema || schema.required?.some((k) => !(k in args)))
      throw Error('Zen tool unavailable: ' + name);
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 10000 });
    if (r.isError || r.content[0]?.type !== 'text') throw Error('Zen could not complete ' + name);
    return r.content[0].text;
  };
  return {
    async open(url, container) {
      const msg = await call('open_url', { url, container, reuse: 'never', active: true });
      const match = msg.match(/^new page tabId=(\d+) /);
      if (!match) throw Error('No new tab');
      return Number(match[1]);
    },
    async read(tabId, code) {
      const raw = await call('evaluate_script', { tabId, code, maxBytes: 1600000 });
      try {
        return JSON.parse(raw);
      } catch {
        throw Error('Browser returned an unreadable response');
      }
    },
    focus: (tabId) => call('select_page', { tabId }),
    close: (tabId) => call('close_page', { tabId }),
    disconnect: () => client.close(),
  };
}
