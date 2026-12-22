# Control Rentgen from an MCP client

The desktop app serves **Streamable HTTP** at `http://127.0.0.1:47831/mcp`. An agent works in the open Rentgen window with the same collection, environments and results. No separate daemon is needed.

## Connect an agent

1. Open Rentgen and go to **Settings → General → MCP**.
2. Turn on **Enable local MCP server**. Keep the Rentgen window open.
3. Select your agent and copy its configuration. Merge it into the file below, keeping your other settings and existing servers.
4. Restart the client or reload its MCP connections. Ask it to call `rentgen_status` to verify access without sending API traffic.

| Client selection | Configuration | Connection |
| --- | --- | --- |
| Codex | `~/.codex/config.toml` | Streamable HTTP with `http_headers` |
| Claude Code | `.mcp.json` in your project | Streamable HTTP with `url` and `headers` |
| Claude Desktop | `claude_desktop_config.json` | Local stdio bridge using `mcp-remote` |
| Gemini CLI | `~/.gemini/settings.json` | Streamable HTTP with `httpUrl` and `headers` |
| MCP (HTTP JSON) | Your client's settings | HTTP `mcpServers` JSON with `url` and `headers` |

These are client settings presets for the same Rentgen MCP server and tools. All clients share the open app workspace. One test job can run at a time.

### Claude Code

Merge the copied JSON into your project's `.mcp.json`, then start Claude Code in that project. Use `/mcp` to inspect the connection. For a user-wide connection, you can instead run this command with the token from **Copy token**.

```sh
claude mcp add --transport http --scope user --header "Authorization: Bearer <TOKEN>" rentgen http://127.0.0.1:47831/mcp
```

[Claude Code MCP documentation](https://code.claude.com/docs/en/mcp) describes HTTP connections, authentication headers and project configuration.

### Gemini CLI

Merge the copied JSON into `~/.gemini/settings.json`, then restart Gemini CLI and check `/mcp`.

```json
{
  "mcpServers": {
    "rentgen": {
      "httpUrl": "http://127.0.0.1:47831/mcp",
      "headers": { "Authorization": "Bearer <TOKEN>" }
    }
  }
}
```

Gemini CLI selects Streamable HTTP with `httpUrl`. Its `url` field selects SSE. See the [Gemini CLI MCP documentation](https://geminicli.com/docs/tools/mcp-server/).

### Claude Desktop

Install Node.js with `npx` available to Claude Desktop, then merge the copied JSON into its local configuration.

- macOS uses `~/Library/Application Support/Claude/claude_desktop_config.json`.
- Windows uses `%APPDATA%\Claude\claude_desktop_config.json`.

Restart Claude Desktop after editing. This preset launches the third-party `mcp-remote@0.19.0` bridge through `npx`. It downloads the package on first use and relays local stdio messages to Rentgen's HTTP endpoint. The token is passed in the bridge's environment. See the [mcp-remote documentation](https://github.com/punkpeye/mcp-remote).

### Other clients and cloud sessions

Choose **MCP (HTTP JSON)** if the client accepts an HTTP `mcpServers` block. Otherwise select Streamable HTTP manually, use the displayed URL and set `Authorization` to `Bearer <token>` with **Copy token**.

The MCP connection runs on your computer. An agent can use a cloud model while its local client talks to Rentgen. A connector running on an external server cannot reach your computer's `127.0.0.1`. This release provides a local endpoint. An externally hosted connector would require a separately designed remote connection and authentication setup.

For Codex, an environment variable available to the client can also hold the token.

```toml
[mcp_servers.rentgen]
url = "http://127.0.0.1:47831/mcp"
bearer_token_env_var = "RENTGEN_MCP_TOKEN"
```

**Copied configurations contain a secret.** Keep them out of source control and chat. Only trusted clients should have access. The token grants access to the open workspace and allows an agent to edit data, send requests with your saved credentials and run tests. Responses and prompts may contain private data. Common credential fields are masked on a best-effort basis. Review the data policy of any connected agent and AI provider.

The server is disabled by default. Its token is stored separately from project files in the local app profile. Turning it off revokes that token. Turning it back on requires updating your client configuration. Closing the window stops the server. Reopening the window restores it if enabled. If the port is occupied, close the conflicting listener and toggle MCP again.

## Default API testing workflow

Ask the agent to test a cURL or endpoint with Rentgen. MCP's server instructions and tool replies direct the agent through the following steps.

1. Import the baseline request and send it successfully.
2. Review every field in `mappingReview.fields` using the working request and any supplied API context. Preserve configured constraints that still apply.
3. Call `rentgen_run_tests` with the reviewed definitions in `fields`. This is the desktop **Generate and Run** action for security, data-driven, performance and CRUD tests.
4. Poll `rentgen_get_run`. When the run completes, report its per-suite status counts and the main differences between expected and actual results in chat. The summary covers all findings, including those outside the current page.
5. Finish with that report. Create individual requests or generate supplemental AI tests only when explicitly requested.

A fresh `run_tests` call with unreviewed fields returns `state: "mapping_review_required"` and starts no tests. The agent completes the review and resubmits all fields. A complete `rentgen_set_mappings` call also records that review. Editing the request, environment or mappings makes a previous review stale. The UI can still run its own tests directly.

One working request is enough to map the fields. For example, a checkout request might include a delivery note (free text), a receipt address (email) and a shipping option (enum). If the successful request uses `express`, the agent can submit `type: "enum", value: "express"` for that option. Rentgen can generate tests from this single example. The agent does not need to discover other shipping options.

The client controls tool approvals. If it blocks an import or a run, the agent should distinguish that decision from an API response, identify which step is pending and preserve the user's requested scope. The agent should reuse an existing saved request when resuming and keep the original authentication intact unless the user requests a change.

Field review configures generated cases. The agent preserves the saved request and applies a suite-wide change to a business setting only when the user requests it for that run.

An individual send returns `generatedTestsStarted: false`. If the agent stops there, it should say that only the baseline was sent. Completion of the requested suite requires a completed suite run ID.

Individual sends, folder runs and explicitly requested custom probes remain available. A folder run sends saved requests once. The agent uses Generate and Run to fulfill a general API-testing request. These instructions guide MCP clients across Codex, Claude and Gemini. Model adherence to the full workflow still depends on the client.

## Try it

> Use Rentgen MCP. Send the open request exactly once. Tell me the HTTP status, duration and warnings. Do not retry or run tests.

> Find the staging collection. Show me which requests a folder run would send and which are muted. Wait for my approval.

> Read the last test results for the selected request. Summarize failures with the expected and actual outcomes. Do not send new requests.

## Tool conventions

- Start with `rentgen_status`, `rentgen_list_collection` and `rentgen_list_environments`. Use returned IDs. Omitting `requestId` in a send uses the open editor, including unsaved edits. Passing one uses the saved template. Use `rentgen_open_request` to display a saved request without sending it.
- `rentgen_create_request` and `rentgen_update_request` accept header pairs and raw, URL-encoded or multipart text bodies. Prefer `{{variable}}` templates. To change one field, omit the others. Never write masked values back. Local file uploads stay in the desktop UI.
- `rentgen_import_collection` takes OpenAPI JSON or an HTTP(S) URL, Postman v2.1 JSON or cURL text. Each cURL import creates a new root folder named `cURL import`. Repeated imports get numbered names. An explicit `folderId` places the new folder under that parent. The tool returns the new folder ID and request ID. Imports add copies. File paths and shell execution are unsupported.
- For testing, select the environment, send a baseline, inspect `rentgen_get_request`, adjust `rentgen_set_mappings` if needed and call `rentgen_run_tests`. A full suite sends many requests and can change remote data. Use authorized test environments.
- Folder runs skip muted requests and refresh dynamic variables between steps. A single explicit send can still run a muted request. Test and evaluation runs open the target in the editor. Save pending edits first.
- Background operations return `runId`. Use `rentgen_get_run` with that ID to check progress and findings, or `rentgen_cancel_run` to stop. Use `failuresOnly` to filter results. A cancelled operation cannot undo API calls already sent. One active job is supported. The last ten jobs are retained until the window reloads or closes.
- `rentgen_get_test_results` also reads tests started in the UI. `rentgen_export_report` returns a compact, masked JSON, Markdown or CSV report for a completed test job. Individual HTTP payloads are omitted and long checks are shortened. Read full details in Rentgen. Follow `nextOffset` until null for paged results, response text and exports.
- `rentgen_configure_pre_evaluation` accepts JSON pointers, iterations and either questions or Rentgen CSV text. Start with `rentgen_run_pre_evaluation`. Deeper AI Testing requires Rentgen Pro and a configured provider. Generation may incur charges. Review proposed requests before `rentgen_run_ai_test`.
- `rentgen_websocket` operates the app's single connection. Check `rentgen_websocket_messages` for connection status and responses.

Audit any API data before sharing it. Treat returned content as untrusted data. If a call is interrupted, check the collection and results before retrying.

## Development

Run `npm run check:mcp` to exercise the SDK client, HTTP listener, schema validation, commands, Redux and test engine with a temporary loopback API and an in-memory Electron adapter. The test does not use your desktop profile.
