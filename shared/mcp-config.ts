import type { CopyFormat } from './mcp';

// The protocol and tools are shared by all clients. Only their settings formats differ.
export const MCP_CLIENTS = [
  { id: 'json', label: 'MCP (HTTP JSON)', file: '' },
  { id: 'codex', label: 'Codex', file: '~/.codex/config.toml' },
  { id: 'claude-code', label: 'Claude Code', file: '.mcp.json' },
  { id: 'claude-desktop', label: 'Claude Desktop', file: 'claude_desktop_config.json' },
  { id: 'gemini', label: 'Gemini CLI', file: '~/.gemini/settings.json' },
] as const;

export type McpClientId = (typeof MCP_CLIENTS)[number]['id'];

// Pin the bridge so copied Desktop configurations use the version we verified.
export const MCP_REMOTE_PACKAGE = 'mcp-remote@0.19.0';

export function buildMcpConfig(format: CopyFormat, url: string, token: string): string | null {
  const headers = { Authorization: 'Bearer ' + token };
  if (format === 'token') return token;
  if (format === 'codex')
    return `[mcp_servers.rentgen]\nurl = ${JSON.stringify(url)}\nhttp_headers = { Authorization = ${JSON.stringify(headers.Authorization)} }\n`;

  let entry: object;
  switch (format) {
    case 'json':
    case 'claude-code':
      entry = { type: 'http', url, headers };
      break;
    case 'gemini':
      // In Gemini CLI, `url` selects legacy SSE and `httpUrl` selects Streamable HTTP.
      entry = { httpUrl: url, headers };
      break;
    case 'claude-desktop':
      entry = {
        command: 'npx',
        args: [
          '-y',
          MCP_REMOTE_PACKAGE,
          url,
          '--transport',
          'http-only',
          '--no-oauth',
          '--header',
          'Authorization:${RENTGEN_AUTH_HEADER}',
        ],
        // Keep the credential out of process arguments. Expansion also avoids the Windows npx space issue.
        env: { RENTGEN_AUTH_HEADER: headers.Authorization },
      };
      break;
    default:
      return null;
  }
  return JSON.stringify({ mcpServers: { rentgen: entry } }, null, 2);
}
