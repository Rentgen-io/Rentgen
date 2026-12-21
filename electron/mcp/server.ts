import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { Command, Reply, ToolName, tools } from 'shared/mcp';
import { MCP_INSTRUCTIONS } from 'shared/mcp-instructions';

type Invoke = (command: Command, signal: AbortSignal) => Promise<Reply>;

function buildServer(version: string, invoke: Invoke) {
  const server = new McpServer(
    { name: 'Rentgen', version },
    {
      instructions: MCP_INSTRUCTIONS,
    },
  );
  for (const name of Object.keys(tools) as ToolName[]) {
    server.registerTool('rentgen_' + name, tools[name], async (args, context) => {
      // The SDK validates args against this exact tool's strict schema before calling us.
      const reply = await invoke({ name, args } as Command, context.mcpReq.signal);
      if ('error' in reply) return { isError: true, content: [{ type: 'text', text: reply.error }] };
      return { structuredContent: reply.data, content: [{ type: 'text', text: JSON.stringify(reply.data) }] };
    });
  }
  return server;
}

export async function startServer(port: number, token: string, version: string, invoke: Invoke) {
  const handler = createMcpHandler(() => buildServer(version, invoke));
  const serve = toNodeHandler(handler);
  const authorization = Buffer.from('Bearer ' + token);
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const host = '127.0.0.1:' + req.socket.localPort;
    res.setHeader('Cache-Control', 'no-store');
    if (req.headers.host !== host || (req.headers.origin !== undefined && req.headers.origin !== 'http://' + host)) {
      res.writeHead(403).end();
      return;
    }
    if (req.url !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    const provided = Buffer.from(req.headers.authorization ?? '');
    if (provided.length !== authorization.length || !timingSafeEqual(provided, authorization)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end();
      return;
    }
    try {
      await serve(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve());
    });
  } catch (error) {
    await handler.close();
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No MCP address');
  return {
    url: 'http://127.0.0.1:' + address.port + '/mcp',
    async close() {
      server.close();
      server.closeAllConnections();
      await handler.close();
    },
  };
}
