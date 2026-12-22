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
      JSON.stringify({ reply: 'hello', sequence: 'linked-value', password: 'private-text', token: 'response-secret' }),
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
});
