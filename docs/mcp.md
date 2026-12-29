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

For “test this cURL with Rentgen”, the agent imports the request and sends one baseline. It reviews the detected field mappings, corrects misidentified types, and passes the reviewed fields to `rentgen_run_tests` (**Generate & Run**). One known-good example is enough for an enum.

The agent polls the returned `runId` and summarizes the engine's results in chat. A `mapping_review_required` response means the run is waiting for reviewed fields. An individual send returns `generatedTestsStarted: false`.

The client controls approvals. If it blocks a step, the agent reports where it stopped. The saved request and scenario are preserved unless the user asks for changes.

## Generate & Run chat report

A completed test job links to `rentgen_review_run`. The first call returns candidate groups from the entire run, with counts and up to three short field input examples. The response also includes the recorded Security Tests and Performance Insights checks across all statuses. A passing ping can explain how to interpret a slow API response. Manual checks represent pending coverage. Read all pages using `nextOffset`. Group IDs are local to the supplied `runId`.

The agent supplies a short `securitySummary` and `performanceSummary` even when there are no candidate groups. The performance guidance uses Rentgen’s classifications for ping, median response time and estimated network share. High network latency calls for checking the connection and repeating near the test environment. A passing ping with slow sequential responses points to a controlled load test as the next measurement. An unavailable ping leaves the source of the delay open.

The agent reviews the evidence and submits `review.findings` in priority order, with a title, an action and the supporting group IDs for each defect. Use `excludedGroupIds` for groups that do not warrant action. Each candidate must be accounted for once. Rentgen calculates the affected check counts and renders expected and observed behavior from the recorded results. The final chat reply uses the returned `displayMarkdown`, starting at offset zero and joining subsequent fragments with a newline. Incomplete runs have no completed defect report.

## Compare two environments

Pass the two cURLs to `rentgen_prepare_regression`, baseline first. It creates a regression folder and two local Rentgen environments. The request refers to the environment's URL and header variables. The two environments share a request when its template matches. Preparation sends no traffic and returns both pairs of IDs. Credentials supplied here are saved as local Rentgen environment values.

Use **Select for Compare** on the completed baseline before changing environments. **Compare with Selected** on the completed second run opens the desktop comparison. The MCP equivalents are `rentgen_select_for_compare` and `rentgen_compare_with_selected`. For MCP runs, supply the matching completed `runId` to guard against a changed editor selection. For a desktop run, omit it to use the displayed results.

Preparation returns `state: "prepared"`. If either suite is blocked, report the environment and blocked step. A successful comparison returns `state: "compared"`. The comparison reply contains the total and paginated findings from the desktop **Potential Bugs** tab. Each entry describes a change such as a different HTTP status or a field appearing, disappearing or changing type. For chat, use the returned `displayMarkdown` from offset zero and append later pages with a newline until `nextOffset` is null. It uses the desktop language, comparison title, Potential Bugs heading, and Name and Description columns. A completed comparison with no findings displays the same empty-state message as the desktop. Full response diffs remain available in the desktop view. A total of zero means the Potential Bugs comparison found no issues in that pair.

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
