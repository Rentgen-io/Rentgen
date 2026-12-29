import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { startServer } from '../electron/mcp/server';
import { tools } from '../shared/mcp';
import { buildMcpConfig } from '../shared/mcp-config';
import { HttpRequest } from '../shared/types/http';
import { cancelCall, handleCommand } from '../src/mcp/commands';
import { store } from '../src/store';
import { requestActions } from '../src/store/slices/requestSlice';
import { SecurityTests } from '../src/test-engine/SecurityTests';
import { selectMainView } from '../src/store/selectors/uiSelectors';
import i18n from '../src/i18n';
import { groupRunEvidence, formatRunReview, suiteReviewContext } from '../src/mcp/runReview';
import { TestStatus } from '../shared/types/testing';
import { formatComparisonPage } from '../src/mcp/comparisonFormat';
import { resetEditor } from '../src/services/editor';

test('MCP client → local HTTP server → Rentgen commands and store', async (t) => {
  const calls: HttpRequest[] = [];
  let saved = 0;
  let failWrite = false;
  const save = async () => {
    await delay(4);
    saved++;
    return { success: !failWrite };
  };
  const controllers = new Map<string, AbortController>();
  const api = createServer((req, res) => {
    if (req.url === '/slow') return;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        reply: 'hello', sequence: 'linked-value', password: 'private-text', token: 'response-secret',
        ...(req.url?.startsWith('/b?') ? { extra: null } : {}),
      }),
    );
  });
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    api.close();
    api.closeAllConnections();
  });
  const address = api.address();
  assert(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  // Only the Electron boundary is substituted. Never use real userData or non-loopback APIs.
  const electronAPI = {
    saveCollection: save,
    saveDynamicVariables: save,
    saveEnvironments: save,
    saveMappings: save,
    saveHistory: save,
    disconnectWss: () => undefined,
    pingHost: async () => 1,
    abortHttp: (id: string) => controllers.get(id)?.abort(),
    sendHttp: async (request: HttpRequest, id: string) => {
      assert.equal(new URL(request.url).origin, base);
      calls.push(request);
      const controller = new AbortController();
      controllers.set(id, controller);
      try {
        const response = await fetch(request.url, {
          method: request.method,
          headers: request.headers,
          body: request.body ? JSON.stringify(request.body) : undefined,
          signal: controller.signal,
        });
        return {
          status: '200 OK',
          time: 4,
          headers: { 'content-type': 'application/json', 'set-cookie': 'session-secret' },
          body: await response.json(),
        };
      } catch {
        return { status: controller.signal.aborted ? 'Aborted' : 'Error', time: 0, headers: {}, body: null };
      } finally {
        controllers.delete(id);
      }
    },
  };
  Object.assign(globalThis, { window: { electronAPI } });
  const token = randomUUID();
  const server = await startServer(0, token, '1.0.0', (cmd, signal) => {
    const id = randomUUID();
    signal.addEventListener('abort', () => cancelCall(id), { once: true });
    return handleCommand(id, cmd);
  });
  t.after(() => server.close());
  const headers = { Authorization: 'Bearer ' + token };
  const client = new Client({ name: 'rentgen-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers } }));

  async function call(name: string, args: Record<string, unknown> = {}, expectError = false) {
    const result = await client.callTool({ name: 'rentgen_' + name, arguments: args });
    const text = JSON.stringify(result.content);
    assert.equal(!!result.isError, expectError, name + ': ' + text.slice(0, 300));
    assert.doesNotMatch(text, /private-text|session-secret|response-secret|test-credential/);
    return result.structuredContent as Record<string, any>;
  }
  async function waitForJob(runId: string, expected = 'completed') {
    for (let i = 0; i < 200; i++) {
      const job = await call('get_run', { runId });
      if (['completed', 'failed', 'cancelled'].includes(job.state)) {
        assert.equal(job.state, expected, JSON.stringify(job).slice(0, 400));
        return job;
      }
      await delay(20);
    }
    assert.fail('Job timed out');
  }

  await t.test('Claude Code and Gemini HTTP configurations authenticate with the server', async () => {
    for (const format of ['claude-code', 'gemini'] as const) {
      const config = JSON.parse(buildMcpConfig(format, server.url, token)!);
      const entry = config.mcpServers.rentgen;
      const url = format === 'gemini' ? entry.httpUrl : entry.url;
      if (format === 'gemini') assert.equal(entry.url, undefined);
      const other = new Client({ name: format, version: 'test' });
      try {
        await other.connect(
          new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: entry.headers } }),
        );
        const result = await other.callTool({ name: 'rentgen_status', arguments: {} });
        assert(!result.isError);
      } finally {
        await other.close();
      }
    }
    const desktop = JSON.parse(buildMcpConfig('claude-desktop', server.url, token)!).mcpServers.rentgen;
    assert(!desktop.args.join(' ').includes(token));
    assert.equal(desktop.env.RENTGEN_AUTH_HEADER, 'Bearer ' + token);
    assert(desktop.args.includes('--no-oauth'));
    assert.equal(buildMcpConfig('invalid' as never, server.url, token), null);
  });

  await t.test('authentication, origin, schema validation and discovery', async () => {
    assert.equal((await fetch(server.url, { method: 'POST' })).status, 401);
    assert.equal(
      (await fetch(server.url, { method: 'POST', headers: { Authorization: 'Bearer invalid' } })).status,
      401,
    );
    assert.equal(
      (await fetch(server.url, { method: 'POST', headers: { ...headers, Origin: 'https://example.org' } })).status,
      403,
    );
    const listed = (await client.listTools()).tools;
    assert.deepEqual(
      listed.map((t) => t.name).sort(),
      Object.keys(tools)
        .map((n) => 'rentgen_' + n)
        .sort(),
    );
    assert.match(client.getInstructions() ?? '', /DEFAULT WORKFLOW/);
    assert.equal(listed.find((tool) => tool.name === 'rentgen_run_tests')?.title, 'Generate and Run');
    assert.equal((await call('status')).busy, false);
    await call('send_request', { requestId: 'missing' }, true);
    await call('send_request', { unexpected: true }, true);
    await call(
      'create_request',
      {
        folderId: 'default',
        method: 'POST',
        url: base,
        body: { mode: 'formdata', formdata: [{ type: 'file', src: '/invalid' }] },
      },
      true,
    );
    assert.equal(calls.length, 0);
  });

  await t.test('send exactly one request from the open unsaved editor', async () => {
    store.dispatch(requestActions.setUrl(base + '/open'));
    store.dispatch(requestActions.setMethod('POST'));
    const response = await call('send_request');
    assert.equal(response.statusCode, 200);
    assert.equal(response.generatedTestsStarted, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'POST');
    assert.equal(store.getState().response.httpResponse?.status, '200 OK');
    assert.equal((await call('get_response')).body.content, response.body.content);
    store.dispatch(requestActions.resetRequest());
  });

  const { folderId } = await call('create_folder', { name: 'Demo' });
  assert(saved > 0);
  const nested = (await call('create_folder', { name: 'Nested', parentId: folderId })).folderId;
  const { environmentId } = await call('save_environment', {
    title: 'Local',
    variables: [
      { key: 'host', value: base },
      { key: 'auth', value: 'test-credential' },
    ],
  });
  await call('select_environment', { environmentId });
  const { requestId } = await call('create_request', {
    folderId: nested,
    name: 'Echo',
    method: 'POST',
    url: '{{host}}/echo',
    headers: [{ key: 'Authorization', value: 'Bearer {{auth}}' }],
    body: { mode: 'raw', raw: '{"prompt":"hello"}' },
  });
  await t.test('nested CRUD, environment substitution, dynamic extraction, mapping, mute and folder runs', async () => {
    const later = (await call('create_request', { folderId: nested, method: 'GET', url: '{{host}}/{{seq}}' }))
      .requestId;
    await call('move_item', { nodeId: later, targetId: requestId, position: 'after' });
    await call('move_item', { nodeId: folderId, targetId: nested, position: 'inside' }, true);
    const muted = (await call('create_request', { folderId, method: 'GET', url: base + '/ignored' })).requestId;
    await call('update_request', { requestId: muted, muted: true });
    const single = await call('send_request', { requestId, includeBody: false });
    assert.equal(single.statusCode, 200);
    assert(!single.body);
    await call('set_dynamic_variable', { requestId, environmentId, key: 'seq', selector: 'sequence', source: 'body' });
    await call('list_environments');
    await call('get_request', { requestId });
    const before = calls.length;
    const run = await call('run_folder', { folderId });
    assert.equal((await waitForJob(run.runId)).total, 2);
    assert.deepEqual(
      calls.slice(before).map((c) => c.url),
      [base + '/echo', base + '/linked-value'],
    );
    assert.equal(calls[before].headers.Authorization, 'Bearer test-credential');
    await call('set_mappings', { requestId, fields: [{ path: 'prompt', location: 'body', type: 'do-not-test' }] });
    assert.equal((await call('get_request', { requestId })).mappings.body.prompt.type, 'do-not-test');
    assert.equal(store.getState().collection.selectedRequestId, null);
    await call('delete_item', { nodeId: muted, confirmName: 'mismatch' }, true);
    await call('delete_item', { nodeId: muted, confirmName: base + '/ignored' });
  });

  await t.test('run tests and export, pre-evaluation and license checks', async () => {
    assert.equal((await call('open_request', { requestId })).requestId, requestId);
    const run = await call('run_tests', { requestId });
    assert((await waitForJob(run.runId)).total > 0);
    assert((await call('get_test_results', { requestId })).total > 0);
    const report = await call('export_report', { runId: run.runId, format: 'md' });
    assert.match(report.content, /Rentgen Report/);
    await call('configure_pre_evaluation', {
      requestId,
      promptPath: '/prompt',
      responsePath: '/reply',
      iterations: 2,
      questions: [{ prompt: 'sample', contains: ['hello'] }],
    });
    const evaluation = await call('run_pre_evaluation', { requestId });
    const job = await waitForJob(evaluation.runId);
    assert.equal(job.total, 2);
    assert.equal(job.failed, 0);
    await call('generate_ai_tests', { requestId }, true);
    store.dispatch(requestActions.setUrl(base + '/modified'));
    await call('open_request', { requestId }, true);
    assert.equal(store.getState().request.url, base + '/modified');
    store.dispatch(requestActions.setUrl('{{host}}/echo'));
  });

  await t.test('cancel a blocked folder and reject overlapping sends', async () => {
    const slow = (await call('create_folder', { name: 'Slow' })).folderId;
    await call('create_request', { folderId: slow, method: 'GET', url: base + '/slow' });
    const { runId } = await call('run_folder', { folderId: slow });
    await call('send_request', { requestId }, true);
    await call('cancel_run', { runId });
    await waitForJob(runId, 'cancelled');
    assert.equal(store.getState().collectionRun.runningFolderId, null);
    assert.equal(controllers.size, 0);
  });

  await t.test('import without sending, export and report disk errors', async () => {
    const source = JSON.stringify({
      openapi: '3.0.1',
      info: { title: 'Demo' },
      servers: [{ url: base }],
      paths: { '/hello': { get: {} } },
    });
    const imported = await call('import_collection', { format: 'openapi', source });
    assert.equal(imported.requests, 1);
    const exported = await call('export_collection', { folderId: imported.folderIds[0] });
    assert.equal(JSON.parse(exported.content).item.length, 1);
    await call('import_collection', { format: 'postman', source: exported.content });
    const curl = { format: 'curl', source: 'curl ' + base + '/echo' };
    const first = await call('import_collection', curl);
    const second = await call('import_collection', curl);
    assert.notEqual(first.folderId, second.folderId);
    assert.equal(first.folderName, 'cURL import');
    assert.equal(second.folderName, 'cURL import (2)');
    for (const entry of [first, second]) {
      const root = store.getState().collection.data.item.find((f) => f.id === entry.folderId);
      assert.deepEqual(root?.item.map((node) => node.id), [entry.requestId]);
    }
    const nested = await call('import_collection', { ...curl, folderId });
    const children = await call('list_collection', { folderId });
    assert(children.items.some((f: any) => f.id === nested.folderId && f.parentId === folderId));
    assert(children.items.some((f: any) => f.id === nested.requestId && f.parentId === nested.folderId));
    const collectionBefore = store.getState().collection.data;
    await call('import_collection', { format: 'curl', source: 'invalid' }, true);
    assert.equal(store.getState().collection.data, collectionBefore);
    failWrite = true;
    await call('create_folder', { name: 'Save error' }, true);
    await call('select_environment', { environmentId });
    failWrite = false;
    await call('create_folder', { name: 'Retry' });
  });
  await t.test('cURL testing reviews semantic mappings before the built-in Generate and Run suite', async () => {
    const source = `curl --url '${base}/calculate' -H 'content-type: application/json' --data-raw '{"num1":1342,"num2":234,"operation":"multiply"}'`;
    const imported = await call('import_collection', { format: 'curl', source });
    const id = imported.requestId;
    assert.equal(imported.testingTool, 'rentgen_run_tests');
    const baseline = await call('send_request', { requestId: id });
    assert.equal(baseline.statusCode, 200);
    assert.equal(baseline.mappingReview.state, 'mapping_review_required');
    const operation = baseline.mappingReview.fields.find((f: any) => f.path === 'operation');
    assert.equal(operation.current.type, 'string');
    assert.equal(operation.suggested.type, 'string');
    assert.equal(operation.sample, 'multiply');
    assert.equal((await call('get_request', { requestId: id })).mappingReview.nextTool, 'rentgen_run_tests');

    const before = calls.length;
    const pending = await call('run_tests', { requestId: id });
    assert.equal(pending.state, 'mapping_review_required');
    assert(!pending.runId);
    assert.equal(calls.length, before);
    // All fields must be reviewed, whatever their names.
    await call(
      'run_tests',
      { requestId: id, fields: [{ location: 'body', path: 'operation', type: 'enum', value: 'multiply' }] },
      true,
    );
    const fields = baseline.mappingReview.fields.map((f: any) => ({ ...f.suggested }));
    const operationMapping = fields.find((f: any) => f.path === 'operation');
    operationMapping.type = 'enum';
    await call(
      'run_tests',
      { requestId: id, fields: fields.map((f: any) => (f.path === 'operation' ? { ...f, value: '' } : f)) },
      true,
    );
    assert.equal(calls.length, before);
    // The agent identifies the selector from the endpoint context. The baseline supplies its only example.
    operationMapping.value = operation.sample;
    const run = await call('run_tests', { requestId: id, fields });
    assert(run.runId);
    const result = await waitForJob(run.runId);
    const pinned = await call('select_for_compare', { runId: run.runId });
    assert.equal(pinned.runId, run.runId);
    await call('compare_with_selected', { runId: run.runId }, true);
    assert(result.items.some((f: any) => f.suite === 'Security Tests'));
    assert(result.items.some((f: any) => f.suite === 'Data-Driven Tests'));
    assert(result.items.some((f: any) => f.suite === 'Performance Insights'));
    assert(calls.slice(before).some((request) => request.method === 'OPTIONS'));
    const mapped = await call('get_request', { requestId: id });
    assert.equal(mapped.mappings.body.operation.type, 'enum');
    assert.equal(mapped.mappings.body.operation.value, 'multiply');
    assert.equal(
      mapped.mappingReview.fields.find((f: any) => f.path === 'operation').suggested.value,
      operationMapping.value,
    );
    assert.equal(mapped.mappingReview.state, 'ready');
    const tests = await call('get_test_results', { requestId: id, limit: 100 });
    assert(tests.items.some((f: any) => f.name === 'body.operation' && f.value === 'multiply'));
    const filtered = await call('get_run', { runId: run.runId, failuresOnly: true, limit: 1 });
    assert.deepEqual(filtered.summary, tests.summary);
    assert.deepEqual(result.summary, tests.summary);
    assert.equal(result.nextTool, 'rentgen_review_run');
    const beforeReview = calls.length;
    const evidence = await call('review_run', { runId: run.runId, limit: 1 });
    assert.equal(evidence.state, 'review_required');
    assert(evidence.suiteContext.security.length);
    assert(evidence.suiteContext.performance.some((row: { name: string }) => row.name === 'Ping Latency'));
    assert(evidence.nextOffset !== null);
    const groups = [...evidence.items];
    let offset = evidence.nextOffset;
    while (offset !== null) {
      const next = await call('review_run', { runId: run.runId, offset });
      groups.push(...next.items);
      offset = next.nextOffset;
    }
    const chosen = groups.filter(g => g.name === 'body.operation' && g.status === TestStatus.Fail);
    assert(chosen.length);
    const findings = [{ groupIds: chosen.map(g => g.id), title: 'Unsupported choices accepted', action: 'Check the enum validator.' }];
    const suiteNotes = { securitySummary: 'Security checks reviewed.', performanceSummary: 'Performance checks reviewed.' };
    await call('review_run', { runId: run.runId, review: { ...suiteNotes, findings } }, true);
    const reviewed = await call('review_run', { runId: run.runId, review: {
      ...suiteNotes, findings, excludedGroupIds: groups.filter(g => !chosen.includes(g)).map(g => g.id),
    } });
    assert.equal(reviewed.state, 'reviewed');
    assert.equal(reviewed.total, 1);
    assert.match(reviewed.displayMarkdown, /Unsupported choices accepted/);
    assert.equal(calls.length, beforeReview);

    // Editing mappings through the UI invalidates the previous review.
    store.dispatch(
      requestActions.setBodyParameters({
        ...store.getState().request.bodyParameters,
        operation: { type: 'string', mandatory: true, value: { min: 1, max: 128 } },
      }),
    );
    const again = await call('run_tests');
    assert.equal(again.state, 'mapping_review_required');
    assert(!again.runId);

    // A caller can restore the original free-text mapping without justifying the field name.
    await call('set_mappings', {
      requestId: id,
      fields: [operation.suggested],
    });
    assert.equal((await call('get_request', { requestId: id })).mappings.body.operation.type, 'string');
  });

  await t.test('mapping review also works for an unsaved editor and query enums', async () => {
    resetEditor();
    store.dispatch(requestActions.setMethod('POST'));
    store.dispatch(requestActions.setUrl(base + '/open?shipping=EXPRESS'));
    store.dispatch(requestActions.setBody({ mode: 'raw', raw: '{"note":"free text","receipt":"buyer@example.com"}' }));
    const baseline = await call('send_request');
    const review = baseline.mappingReview;
    assert.equal(review.state, 'mapping_review_required');
    const shipping = review.fields.find((f: any) => f.location === 'query' && f.path === 'shipping');
    assert.equal(shipping.suggested.type, 'enum');
    assert.equal(shipping.suggested.value, 'EXPRESS');
    const receipt = review.fields.find((f: any) => f.path === 'receipt');
    assert.equal(receipt.suggested.type, 'email');
    assert(!Object.hasOwn(receipt.suggested, 'value'));
    assert.equal(review.fields.find((f: any) => f.path === 'note').suggested.type, 'string');
    const run = await call('run_tests', { fields: review.fields.map((f: any) => f.suggested) });
    assert(run.runId);
    assert(run.mappingNotes.some((note: string) => note.includes('shipping')));
    await waitForJob(run.runId);
    assert.equal((await call('get_request')).mappingReview.state, 'ready');
    assert(!Object.hasOwn(store.getState().mappings, 'null'));
    resetEditor();
    store.dispatch(requestActions.setUrl(base + '/no-fields'));
    await call('send_request');
    const noFields = await call('run_tests');
    assert(noFields.runId);
    await waitForJob(noFields.runId);
  });
  await t.test('prepare two environments and compare the selected desktop results', async (t) => {
    // Exercise both functional runs locally. The comparison does not depend on the security suite.
    t.mock.method(SecurityTests.prototype, 'run', async () => ({ crudTests: [], securityTests: [] }));
    resetEditor();
    const count = calls.length;
    const source = (side: string) => `curl '${base}/${side}?view=detail' -b 'sid=fixture-${side}'`;
    const pair = await call('prepare_regression', { baselineCurl: source('a'), comparisonCurl: source('b') });
    assert.equal(calls.length, count);
    assert.equal(pair.state, 'prepared');
    assert.equal(pair.baseline.requestId, pair.comparison.requestId);
    assert.notEqual(pair.baseline.environmentId, pair.comparison.environmentId);
    const template = await call('get_request', { requestId: pair.baseline.requestId });
    assert.doesNotMatch(JSON.stringify(template.request), /fixture-[ab]/);
    const runIds: string[] = [];
    for (const [label, target] of [['a', pair.baseline], ['b', pair.comparison]] as const) {
      await call('select_environment', { environmentId: target.environmentId });
      const reply = await call('send_request', { requestId: target.requestId });
      const actual = calls.at(-1)!;
      assert.equal(actual.url, base + '/' + label + '?view=detail');
      assert.equal(Object.entries(actual.headers).find(([key]) => key.toLowerCase() === 'cookie')?.[1], 'sid=fixture-' + label);
      assert.equal(reply.mappingReview.fields.find((f: any) => f.path === 'view').sample, 'detail');
      const started = await call('run_tests', {
        requestId: target.requestId, fields: reply.mappingReview.fields.map((field: any) => field.suggested),
      });
      await waitForJob(started.runId);
      runIds.push(started.runId);
      if (label === 'a') await call('select_for_compare', { runId: started.runId });
    }
    const beforeCompare = calls.length;
    await call('compare_with_selected', { runId: runIds[0] }, true);
    const diff = await call('compare_with_selected', { runId: runIds[1], limit: 1 });
    assert.equal(diff.state, 'compared');
    assert.equal(diff.baselineRunId, runIds[0]);
    assert.equal(diff.comparisonRunId, runIds[1]);
    assert(diff.total > 0);
    assert.match(diff.items[0].issue, /body.extra/);
    assert(diff.displayMarkdown.startsWith('## Test Results Comparison\n\n### Potential Bugs\n\n| Name | Description |'));
    assert.match(diff.displayMarkdown, /body.extra/);
    const all = await call('compare_with_selected', { limit: 100 });
    const chunks = [diff.displayMarkdown];
    let next = diff.nextOffset;
    while (next !== null) {
      const part = await call('compare_with_selected', { offset: next, limit: 100 });
      chunks.push(part.displayMarkdown);
      next = part.nextOffset;
    }
    assert.equal(chunks.join('\n'), all.displayMarkdown);
    assert.equal(selectMainView(store.getState()), 'comparison');
    assert.equal(store.getState().tests.resultsToCompare.length, 2);
    const repeat = await call('compare_with_selected', { limit: 1 });
    assert.deepEqual(repeat, diff);
    assert.equal(store.getState().tests.resultsToCompare.length, 2);
    assert.equal(calls.length, beforeCompare);
  });
});

test('comparison chat uses the desktop locale and preserves literal issue text', async () => {
  const language = i18n.language;
  try {
    await i18n.changeLanguage('lt');
    assert.equal(formatComparisonPage([], 0), '## Testų rezultatų palyginimas\n\n### Galimos klaidos\n\nGalimų klaidų nerasta');
    const page = formatComparisonPage([{ name: 'a|b', issue: '<tag>\n*test*' }], 1);
    assert.match(page, /Pavadinimas \| Aprašymas/);
    assert(page.endsWith('| a&#124;b | &#60;tag&#62;<br>&#42;test&#42; |'));
    assert.equal(formatComparisonPage([], 1, 1), '');
  } finally {
    await i18n.changeLanguage(language);
  }
});

test('review interprets recorded timing checks together, including passing and unavailable ping', () => {
  const check = (name: string, status: TestStatus, actual: string) => ({
    name, status, actual, expected: '', request: null, response: null,
  });
  const slow = check('Median Response Time', TestStatus.Warning, '740 ms');
  const ping = check('Ping Latency', TestStatus.Pass, '12 ms (high latency 0/5)');
  const context = (...tests: typeof slow[]) => suiteReviewContext([{ name: 'Performance Insights', tests }]);
  assert.match(context(slow, ping).timingAdvice, /controlled load test/);
  assert.equal(context(slow, ping).performance[1].actual, ping.actual);
  assert.match(context(slow, { ...ping, status: TestStatus.Fail }).timingAdvice, /same region/);
  assert.match(context(slow, ping, check('Network Share Calculation', TestStatus.Warning, '45%')).timingAdvice, /same region/);
  assert.match(context(slow, { ...ping, status: TestStatus.Bug }).timingAdvice, /No usable ping/);
  assert.match(context(slow).timingAdvice, /No usable ping/);
  assert.doesNotMatch(context(ping, { ...slow, status: TestStatus.Pass }).timingAdvice, /load test/);
  assert.deepEqual(context().security, []);
  assert.match(context().timingAdvice, /No performance results/);
});

test('run review groups repeated evidence and counts only the checks cited for each defect', () => {
  const row = { suite: 'Data-Driven Tests', name: 'body.quantity', expected: '4xx', actual: '200', status: TestStatus.Fail };
  const rows = [
    { ...row, value: 'bad' }, { ...row, value: 'other' }, { ...row, value: null },
    { ...row, actual: '500', value: 'bad' }, { ...row, name: 'body.password', value: 'fixture-secret' },
    { ...row, status: TestStatus.Warning }, { ...row, status: TestStatus.Manual },
    { ...row, status: TestStatus.Pass }, { ...row, status: TestStatus.Info },
  ];
  const groups = groupRunEvidence(rows);
  assert.equal(groups.length, 5);
  assert.equal(groups[0].count, 2);
  assert.equal(groups[1].inputKind, 'null');
  assert.equal(groups[2].actual, '500');
  assert(!JSON.stringify(groups).includes('fixture-secret'));
  const summary = [{total: 9, byStatus: {
    [TestStatus.Fail]: 5, [TestStatus.Manual]: 1, [TestStatus.Pass]: 1, [TestStatus.Warning]: 1, [TestStatus.Info]: 1,
  }}];
  const findings = [
    { groupIds: [1, 2], title: 'Invalid quantities accepted', action: 'Review validation.' },
    { groupIds: [3], title: 'Unexpected | server error', action: 'Inspect the error handler.' },
  ];
  const suiteNotes = { securitySummary: 'One check needs review.', performanceSummary: 'Ping was unavailable.' };
  const review = { ...suiteNotes, findings, excludedGroupIds: [4, 5] };
  const full = formatRunReview(groups, summary, review, {});
  const first = formatRunReview(groups, summary, review, { limit: 1 });
  const second = formatRunReview(groups, summary, review, { offset: 1, limit: 1 });
  assert.equal(full.total, 2);
  assert.equal(full.displayMarkdown, [first.displayMarkdown, second.displayMarkdown].join('\n'));
  assert(full.displayMarkdown.includes('| 3 | Review validation.'));
  assert(full.displayMarkdown.includes('Unexpected &#124; server error'));
  assert.throws(() => formatRunReview(groups, summary, { ...review, excludedGroupIds: [4, 1] }, {}));
  assert.throws(() => formatRunReview(groups, summary, { ...review, excludedGroupIds: [4, 99] }, {}));
  const empty = formatRunReview([], [], { ...suiteNotes, findings: [] }, {});
  assert.match(empty.displayMarkdown, /### Security Tests\s+One check needs review\./);
  assert.match(empty.displayMarkdown, /### Performance Insights\s+Ping was unavailable\./);
  assert.equal(empty.total, 0);
  assert.match(empty.displayMarkdown, /No actionable defects/);
});
