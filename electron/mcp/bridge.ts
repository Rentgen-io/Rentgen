import { app, BrowserWindow, clipboard, IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Command, CopyFormat, McpStatus, Reply } from 'shared/mcp';
import { buildMcpConfig } from 'shared/mcp-config';
import { startServer } from './server';

const PORT = 47831;

// Scope handlers, pending calls and the listener to this specific window, including on macOS reopen.
export function attachMcp(window: BrowserWindow, entry: string) {
  const contents = window.webContents;
  const ipc = contents.ipc;
  const trusted = (event: IpcMainEvent | IpcMainInvokeEvent) =>
    !contents.isDestroyed() &&
    event.senderFrame === contents.mainFrame &&
    new URL(contents.getURL()).href.split('#')[0] === new URL(entry).href.split('#')[0];

  // Separate from settings.json so project import/export never grants access or shares credentials.
  const path = join(app.getPath('userData'), 'mcp-token');
  const pending = new Map<string, (reply: Reply) => void>();
  let token = '';
  let server: Awaited<ReturnType<typeof startServer>> | undefined;
  let ready = false;
  let error: string | undefined;
  let changing = Promise.resolve();

  const status = (): McpStatus => ({
    enabled: existsSync(path),
    running: !!server && ready,
    url: server?.url ?? 'http://127.0.0.1:' + PORT + '/mcp',
    error,
  });

  function invoke(command: Command, signal: AbortSignal): Promise<Reply> {
    if (!ready || !server || signal.aborted || contents.isDestroyed())
      return Promise.resolve({ error: 'Rentgen is not ready.' });
    if (pending.size >= 16) return Promise.resolve({ error: 'Too many pending calls.' });
    const id = randomUUID();
    return new Promise((resolve) => {
      const cancel = () => {
        if (!contents.isDestroyed()) contents.send('mcp-cancel', id);
        pending.get(id)?.({ error: 'Call interrupted. Check status before retrying.' });
      };
      const timer = setTimeout(cancel, 55000);
      pending.set(id, (reply) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        pending.delete(id);
        resolve(reply);
      });
      signal.addEventListener('abort', cancel, { once: true });
      contents.send('mcp-call', id, command);
    });
  }

  async function stop() {
    const current = server;
    server = undefined;
    token = '';
    if (current && !contents.isDestroyed()) contents.send('mcp-cancel', null);
    pending.forEach((finish) => finish({ error: 'Rentgen disconnected.' }));
    await current?.close();
  }

  function configure(enabled: boolean) {
    changing = changing
      .then(async () => {
        error = undefined;
        if (!enabled) {
          await stop();
          if (existsSync(path)) unlinkSync(path);
          return;
        }
        if (!ready || server || contents.isDestroyed()) return;
        const saved = existsSync(path);
        token = saved ? readFileSync(path, 'utf8') : randomBytes(32).toString('hex');
        if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Invalid credentials');
        server = await startServer(PORT, token, app.getVersion(), invoke);
        if (!ready || contents.isDestroyed()) await stop();
        else if (!saved) writeFileSync(path, token, { mode: 0o600, flag: 'wx' });
      })
      .catch(async (reason) => {
        await stop();
        error = reason?.code === 'EADDRINUSE' ? 'EADDRINUSE' : 'MCP_ERROR';
      });
    return changing;
  }

  ipc.on('mcp-ready', (event) => {
    if (!trusted(event)) return;
    ready = true;
    if (existsSync(path)) void configure(true);
  });
  ipc.on('mcp-reply', (event, id: string, reply: Reply) => {
    if (trusted(event)) pending.get(id)?.(reply);
  });
  ipc.handle('mcp-settings', async (event, enabled?: boolean) => {
    if (!trusted(event)) throw new Error('Invalid sender');
    if (typeof enabled === 'boolean') await configure(enabled);
    else await changing;
    return status();
  });
  ipc.handle('mcp-copy', (event, format: CopyFormat) => {
    if (!trusted(event) || !server || !ready) return false;
    const config = buildMcpConfig(format, server.url, token);
    if (config === null) return false;
    clipboard.writeText(config);
    return true;
  });

  const disconnect = () => {
    ready = false;
    void stop();
  };
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) disconnect();
  });
  contents.on('render-process-gone', disconnect);
  contents.once('destroyed', disconnect);
}
