import { z } from 'zod';

const id = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\w.-]+$/)
  .refine((value) => !Object.hasOwn(Object.prototype, value));
const name = z.string().trim().min(1).max(500);
const target = {
  requestId: id.optional().describe('Saved request ID. Omit to use the open editor, including unsaved edits.'),
};
const environment = {
  environmentId: id.nullable().optional().describe('Defaults to the selected environment. null disables it.'),
};
const page = { offset: z.int().nonnegative().optional(), limit: z.int().min(1).max(100).optional() };
const pair = z.strictObject({ key: name, value: z.string() });
const request = {
  name: name.optional(),
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'QUERY', 'TRACE', 'CONNECT']),
  url: z.string().trim().min(1),
  headers: z.array(pair).optional(),
  body: z
    .union([
      z.strictObject({ mode: z.literal('raw'), raw: z.string() }),
      z.strictObject({ mode: z.literal('urlencoded'), urlencoded: z.array(pair) }),
      z.strictObject({ mode: z.literal('formdata'), formdata: z.array(pair) }),
    ])
    .optional(),
};
const terms = z.array(name).optional();
const mode = z.enum(['AND', 'OR']).optional();
const question = z.strictObject({
  prompt: z.string().min(1),
  contains: terms,
  notContains: terms,
  containsMode: mode,
  notContainsMode: mode,
});
const field = z.strictObject({
  reason: z.string().trim().min(1).max(2000).optional().describe('Optional context for a mapping decision.'),
  location: z.enum(['body', 'query']),
  path: name,
  type: z.enum([
    'boolean',
    'currency',
    'date_yyyy_mm_dd',
    'email',
    'enum',
    'ftp_url',
    'guid',
    'ipv4',
    'number',
    'numeric_string',
    'phone',
    'string',
    'url',
    'do-not-test',
    'randomString',
    'randomInt',
    'randomEmail',
    'randomGuid',
  ]),
  mandatory: z.boolean().optional(),
  value: z
    .union([z.string(), z.strictObject({ min: z.number(), max: z.number() })])
    .optional()
    .describe(
      'For a new enum use one known-good choice from the request. For a range use {min,max}. Omit for email and other types without a range or enum setting.',
    ),
  overrides: z
    .array(z.strictObject({ value: z.union([z.string(), z.number(), z.boolean(), z.null()]), valid: z.boolean() }))
    .optional(),
});

function tool<T extends z.ZodRawShape>(
  description: string,
  shape: T,
  access: 'read' | 'write' | 'network' | 'delete' = 'read',
  title?: string,
) {
  return {
    ...(title ? { title } : {}),
    description,
    inputSchema: z.strictObject(shape),
    annotations: {
      readOnlyHint: access === 'read',
      destructiveHint: access === 'delete' || access === 'network' || access === 'write',
      openWorldHint: access === 'network',
    },
  };
}

// The only operations exposed across the IPC boundary. The renderer imports their types only.
export const tools = {
  status: tool('Start here. Current editor, selected environment, running job and available testing features.', {}),
  run_tests: tool(
    'PRIMARY API TESTING TOOL. Runs the same Generate and Run action as Rentgen UI, generating security, data-driven, performance and CRUD checks. Requires a successful baseline and reviewed mappings. Submit fields for ALL parameters, or review them with set_mappings first. Without a review, returns mapping_review_required and starts no tests. Once ready, returns runId. Poll get_run, then inspect results.',
    {
      ...target,
      fields: z
        .array(field)
        .optional()
        .describe(
          'Review mappingReview.fields[].suggested and submit every body/query parameter. When changing a string to enum, replace its range with the single known-good sample. Omit fields only when already reviewed or there are no fields.',
        ),
    },
    'network',
    'Generate and Run',
  ),
  list_collection: tool(
    'Find folders and requests by name or URL. Returns IDs and parent IDs. Defaults to 50 entries.',
    { folderId: id.optional(), search: name.optional(), ...page },
  ),
  open_request: tool(
    'Open a saved request in the desktop editor without sending. Refuses to discard unsaved edits.',
    { requestId: id },
    'write',
  ),
  get_test_results: tool(
    'Inspect the latest test results from the UI or MCP without rerunning tests. Includes a per-suite summary.',
    { ...target, failuresOnly: z.boolean().optional(), ...page },
  ),
  get_request: tool(
    'Inspect the baseline template and mappingReview before Generate and Run. Use each field’s role, sample and available API context to choose its semantic type. Credentials are masked.',
    target,
  ),
  send_request: tool(
    'Send ONE baseline or explicitly requested HTTP request. Returns mappingReview with the next step for API testing. For test-this-API tasks, send once, review mappings, then use rentgen_run_tests for Generate and Run.',
    { ...target, ...environment, includeBody: z.boolean().optional() },
    'network',
  ),
  get_response: tool('Read the latest response without sending again. Body is returned as paged text.', {
    ...target,
    offset: z.int().nonnegative().optional(),
  }),
  create_folder: tool('Create a folder at the root or inside parentId.', { name, parentId: id.optional() }, 'write'),
  rename_folder: tool('Rename a folder.', { folderId: id, name }, 'write'),
  move_item: tool(
    'Move a folder or request relative to another item.',
    { nodeId: id, targetId: id, position: z.enum(['inside', 'first', 'before', 'after']) },
    'write',
  ),
  delete_item: tool(
    'Permanently remove a saved request or a folder and its contents. Requires the exact current name.',
    { nodeId: id, confirmName: z.string().min(1) },
    'delete',
  ),
  create_request: tool(
    'Save a request when explicitly asked to author one. Supports {{variable}} templates and raw JSON bodies.',
    { folderId: id, ...request },
    'write',
  ),
  update_request: tool(
    'Patch a saved request. Omitted fields are preserved. Supplied headers/body replace the whole field. Never copy redacted values back.',
    {
      requestId: id,
      ...request,
      method: request.method.optional(),
      url: request.url.optional(),
      body: request.body.nullable(),
      muted: z.boolean().optional(),
    },
    'write',
  ),
  import_collection: tool(
    'Import the baseline for testing from cURL, OpenAPI JSON/HTTP(S) URL or Postman v2.1 JSON. Next send a baseline, review semantic field mappings and use rentgen_run_tests for Generate and Run. Each cURL import creates its own new root folder. Omit folderId unless the user specifies a parent for the new folder. Imports add copies.',
    {
      format: z.enum(['openapi', 'postman', 'curl']),
      source: z.string().min(1).describe('Original import text or URL, with only edits explicitly requested by the user.'),
      folderId: id.optional(),
    },
    'network',
  ),
  export_collection: tool(
    'Return masked Postman v2.1 JSON text, optionally scoped to a folder. Follow nextOffset for more.',
    { folderId: id.optional(), offset: page.offset },
  ),
  list_environments: tool('List environment IDs, variable names and dynamic extraction rules. Values are private.', {}),
  select_environment: tool(
    'Select the environment in Rentgen. null clears selection.',
    { environmentId: id.nullable() },
    'write',
  ),
  save_environment: tool(
    'Create an environment or update by ID. Upserts the supplied variables by key. Unspecified variables are preserved.',
    { environmentId: id.optional(), title: name, variables: z.array(pair).optional() },
    'write',
  ),
  set_dynamic_variable: tool(
    'Extract a {{variable}} from future responses, scoped to one environment or global. Use dot/bracket paths for body or header name for header.',
    { requestId: id, key: name, source: z.enum(['body', 'header']), selector: name, environmentId: id.nullable() },
    'write',
  ),
  set_mappings: tool(
    'Review and set field expectations after a successful baseline. Include ALL body/query fields before Generate and Run. Infer semantic types from the request and supplied context. One known-good example is sufficient for an enum. Unspecified fields retain their mappings.',
    { requestId: id, fields: z.array(field).min(1) },
    'write',
  ),
  run_folder: tool(
    'Send saved folder requests once, sequentially, skipping muted requests. Use rentgen_run_tests for Generate and Run when asked to test an API. Returns runId.',
    { folderId: id, ...environment },
    'network',
  ),
  configure_pre_evaluation: tool(
    'Save LLM evaluation rules. Use JSON pointers like /messages/0/content. Provide questions or Rentgen CSV text.',
    {
      requestId: id,
      promptPath: name,
      responsePath: z.string(),
      iterations: z.int().min(1).max(1000),
      questions: z.array(question).min(1).optional(),
      csv: z.string().optional(),
    },
    'write',
  ),
  run_pre_evaluation: tool(
    'Open target and run saved LLM evaluation questions and iterations. May incur API charges. Returns runId.',
    target,
    'network',
  ),
  generate_ai_tests: tool(
    'Generate supplemental AI tests when explicitly requested. Rentgen Pro sends masked context to the configured provider and may incur charges. Review proposed tests before execution.',
    { ...target, maskedFields: z.array(name).optional() },
    'network',
  ),
  run_ai_test: tool('Run one previously generated AI test by exact name after review.', { ...target, name }, 'network'),
  prepare_regression: tool(
    'Prepare two cURLs for A/B regression in a new folder. Store per-environment URLs and authentication locally and reuse a request template where possible. Returns the environment and request IDs for both sides. Sends no requests.',
    { baselineCurl: z.string().min(1).max(200000), comparisonCurl: z.string().min(1).max(200000) },
    'write',
  ),
  select_for_compare: tool(
    'Select the completed test results currently open in Rentgen as the comparison baseline. Pass the completed runId when available. Sends no requests.',
    { runId: id.optional() },
    'write',
  ),
  compare_with_selected: tool(
    'Compare the current completed results with the selected baseline, open the desktop comparison and return its paginated Potential Bugs findings and UI-formatted displayMarkdown. Start at offset 0; append subsequent pages with a newline. Pass the completed candidate runId when available. Sends no requests.',
    { runId: id.optional(), ...page },
    'write',
  ),
  get_run: tool(
    'Poll runId for progress, completed test suite counts by status and paginated findings. Set failuresOnly to omit passing and informational rows.',
    { runId: id, failuresOnly: z.boolean().optional(), ...page },
  ),
  review_run: tool(
    'Review a completed Generate & Run job without sending requests. Read suiteContext and all evidence pages. Summarize both suites even when there are no defects. Then submit review: group IDs that support the same actionable defect, plus IDs excluded as non-actionable. The reply formats the reviewed report for chat.',
    {
      runId: id,
      ...page,
      review: z.strictObject({
        securitySummary: z.string().trim().min(1).max(1000).describe('Explain the observed security results, their practical impact and any manual or missing coverage in plain language.'),
        performanceSummary: z.string().trim().min(1).max(1000).describe('Explain the measured ping, median and network share when available. Apply suiteContext.timingAdvice in the user’s language.'),
        findings: z.array(z.strictObject({
          groupIds: z.array(z.int().positive()).min(1),
          title: name,
          action: z.string().trim().min(1).max(1000),
        })),
        excludedGroupIds: z.array(z.int().positive()).optional(),
      }).optional(),
    },
  ),
  cancel_run: tool('Stop the specified active job. Already sent requests cannot be undone.', { runId: id }, 'write'),
  export_report: tool('Read a completed test report as masked text. Concatenate pages using nextOffset until null.', {
    runId: id,
    format: z.enum(['json', 'md', 'csv']),
    offset: page.offset,
  }),
  list_history: tool('List recent HTTP request metadata, newest first.', page),
  websocket: tool(
    'Control the single Rentgen WebSocket. Connect uses a saved request or the editor. Poll websocket_messages for connection state and replies.',
    { action: z.enum(['connect', 'send', 'disconnect']), ...target, message: z.string().optional() },
    'network',
  ),
  websocket_messages: tool('Read connection state and messages, newest first.', page),
};

export type ToolName = keyof typeof tools;
export type Input<K extends ToolName> = z.infer<(typeof tools)[K]['inputSchema']>;
export type Command = { [K in ToolName]: { name: K; args: Input<K> } }[ToolName];
export type Reply = { data: Record<string, unknown> } | { error: string };
export type McpStatus = { enabled: boolean; running: boolean; url: string; error?: string };
export type CopyFormat = 'codex' | 'claude-code' | 'claude-desktop' | 'gemini' | 'json' | 'token';
