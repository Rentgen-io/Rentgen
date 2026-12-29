import { postmanToRentgen, rentgenToPostman, validatePostmanCollection } from 'shared/converters/postman';
import type { Input } from 'shared/mcp';
import { PostmanFolder, PostmanNode, PostmanRequest } from 'shared/types/postman';
import { collectRequests, DEFAULT_FOLDER_ID, isFolder } from 'shared/utils/collection';
import { headersToPostmanFormat } from 'shared/utils/headers';
import { generateEnvironmentId, generateFolderId } from 'shared/utils/id';
import { fetchOpenApiSchema } from 'src/api/openapi';
import { extractCurl } from 'src/converters/curl';
import { isOpenApiSchema, openApiToFolder } from 'src/converters/openapi';
import { openRequest } from 'src/services/editor';
import { store } from 'src/store';
import type { Environment } from 'shared/types/environment';
import { environmentActions } from 'src/store/slices/environmentSlice';
import { collectionActions as actions } from 'src/store/slices/collectionSlice';
import { collectionRunActions } from 'src/store/slices/collectionRunSlice';
import { preEvaluationActions } from 'src/store/slices/preEvaluationSlice';
import { testsActions } from 'src/store/slices/testsSlice';
import {
  addFolderToCollection,
  addRequestToCollection,
  canMoveNode,
  findFolderById,
  findRequestById,
  renameRequestInCollection,
} from 'src/utils/collection';
import { isHttpUrl } from 'src/utils/url';
import { check, editor, folder, page, redact, saved, sensitive, textPage } from './common';
import { getMappingReview } from './mappingReview';

const { dispatch, getState } = store;

export function listCollection(args: Input<'list_collection'>) {
  const { data } = getState().collection;
  const items: {
    id: string;
    name: string;
    parentId: string | null;
    type: string;
    method?: string;
    url?: string;
    muted?: boolean;
  }[] = [];
  function visit(nodes: PostmanNode[], parentId: string | null) {
    for (const node of nodes) {
      const base = { id: node.id, name: node.name, parentId };
      if (isFolder(node)) {
        items.push({ ...base, type: 'folder' });
        visit(node.item, node.id);
      } else {
        items.push({
          ...base,
          type: 'request',
          method: node.request.method,
          url: node.request.url,
          muted: !!node.muted,
        });
      }
    }
  }
  visit(args.folderId ? folder(args.folderId).item : data.item, args.folderId ?? null);
  const search = args.search?.toLowerCase();
  return page(
    search ? items.filter((v) => (v.name + ' ' + (v.url ?? '')).toLowerCase().includes(search)) : items,
    args,
  );
}

export function getRequest({ requestId }: Input<'get_request'>) {
  const state = getState();
  const item = requestId ? saved(requestId) : undefined;
  const id = requestId ?? state.collection.selectedRequestId;
  const params = requestId ? state.collectionRun.results[requestId] : state.request;
  return {
    requestId: id,
    name: item?.name,
    request: item?.request ?? editor(),
    preEvaluation: item ? item.preEvaluation : state.preEvaluation.data,
    mappingReview: getMappingReview(requestId),
    apiContext: state.settings.ai.advanced.apiContext,
    mappings: {
      body: params?.bodyParameters ?? (id && state.mappings[id]?.body),
      query: params?.queryParameters ?? (id && state.mappings[id]?.query),
    },
  };
}

function checkTemplate(request: PostmanRequest) {
  check(
    !!request.url &&
      typeof request.url === 'string' &&
      typeof request.method === 'string' &&
      Array.isArray(request.header) &&
      request.header.every((h) => typeof h.key === 'string' && typeof h.value === 'string'),
    'Invalid request template.',
  );
  check(
    !request.body?.formdata?.some((f) => f.type === 'file' || f.src),
    'Use the desktop UI to manage file attachments.',
  );
  check(!request.body?.raw?.includes('"__type"'), 'Reserved body field __type.');
  check(!JSON.stringify(request).includes('[REDACTED]'), 'Omit masked fields instead of saving redaction markers.');
}

export function createRequest(folderId: string, request: PostmanRequest, name?: string) {
  folder(folderId);
  checkTemplate(request);
  dispatch(
    actions.addRequest({
      folderId,
      url: request.url,
      method: request.method,
      headers: request.header,
      body: request.body ?? {},
      preEvaluation: null,
      select: false,
    }),
  );
  const requestId = folder(folderId).item[0].id;
  if (name) dispatch(actions.renameRequest({ requestId, newName: name }));
  return { requestId, folderId, nextTool: 'rentgen_send_request', testingTool: 'rentgen_run_tests' };
}

export function guardEditor() {
  const state = getState();
  const id = state.collection.selectedRequestId;
  const current = editor();
  const previous = id && findRequestById(state.collection.data, id)?.request;
  const clean = previous
    ? previous.method === current.method &&
      previous.url === current.url &&
      JSON.stringify(previous.header) === JSON.stringify(current.header) &&
      JSON.stringify(previous.body ?? {}) === JSON.stringify(current.body)
    : !current.url && !current.header.length && !current.body?.mode && !current.body?.raw && !state.preEvaluation.data;
  check(
    clean && !state.websocket.connected && !state.environment.isEditing,
    'Save or clear unsaved edits and disconnect the WebSocket first.',
  );
}

export function updateRequest(args: Input<'update_request'>) {
  const { requestId, name, muted } = args;
  const item = saved(requestId);
  const previous = item.request;
  if (args.method || args.url || args.headers || args.body !== undefined) {
    const current = getState().collection.selectedRequestId === requestId;
    if (current) guardEditor();
    const request = {
      method: args.method ?? previous.method,
      url: args.url ?? previous.url,
      header: args.headers ?? previous.header,
      body: args.body === undefined ? previous.body : (args.body ?? {}),
    };
    checkTemplate(request);
    dispatch(
      actions.updateRequest({
        requestId,
        url: request.url,
        method: request.method,
        headers: request.header,
        body: request.body ?? {},
        preEvaluation: null,
      }),
    );
    dispatch(collectionRunActions.clearFolderResults([requestId]));
    dispatch(testsActions.clearRequestResults(requestId));
    dispatch(preEvaluationActions.clearRequestReport(requestId));
    if (current) openRequest(requestId, true);
  }
  if (name) dispatch(actions.renameRequest({ requestId, newName: name }));
  if (muted !== undefined) dispatch(actions.setRequestMuted({ requestId, muted }));
  return { requestId, muted: !!saved(requestId).muted };
}

export function moveItem(args: Input<'move_item'>) {
  check(
    canMoveNode(getState().collection.data, args.nodeId, args.targetId, args.position),
    'Invalid move. Check IDs and folder ancestry.',
  );
  dispatch(actions.moveNode(args));
  return { nodeId: args.nodeId };
}

export function deleteItem({ nodeId, confirmName }: Input<'delete_item'>) {
  const { data, selectedRequestId } = getState().collection;
  const group = findFolderById(data, nodeId);
  check(
    nodeId !== DEFAULT_FOLDER_ID && (group ?? saved(nodeId)).name === confirmName,
    'Protected folder or name does not match.',
  );
  const ids = group ? collectRequests(group.item).map((v) => v.id) : [nodeId];
  check(!selectedRequestId || !ids.includes(selectedRequestId), 'Close the selected request before deleting it.');
  dispatch(group ? actions.removeFolder(nodeId) : actions.removeRequest(nodeId));
  dispatch(collectionRunActions.clearFolderResults(ids));
  for (const id of ids) {
    dispatch(testsActions.clearRequestResults(id));
    dispatch(preEvaluationActions.clearRequestReport(id));
  }
  return { nodeId, removedRequests: ids.length };
}

// Build both environments locally. Never send either cURL during preparation.
export function prepareRegression({ baselineCurl, comparisonCurl }: Input<'prepare_regression'>) {
  const sources = [baselineCurl, comparisonCurl].map((source) => {
    const { method, url, headers, body } = extractCurl(source);
    const header = headersToPostmanFormat(headers);
    checkTemplate({ method, url, header, body });
    check(isHttpUrl(url), 'Each cURL must contain an HTTP(S) URL.');
    return { method, url, header, body: body ?? {} };
  });
  const state = getState();
  const folderId = generateFolderId();
  let collection = addFolderToCollection(state.collection.data, 'Regression', null, folderId);
  const group = collection.item[0];
  const environments: Environment[] = [];
  const requestIds: string[] = [];
  let baselineTemplate: string | undefined;

  for (const [index, source] of sources.entries()) {
    // Scope placeholders to this pair so an unrelated environment cannot supply its own URL or credentials.
    const urlKey = folderId + '_url';
    const variables = [{ key: urlKey, value: source.url }];
    const header = source.header.map(({ key, value }) => {
      const normalized = key.toLowerCase();
      const other = sources[1 - index].header.find((entry) => entry.key.toLowerCase() === normalized);
      if (!sensitive.test(key) && other?.value === value) return { key: normalized, value };
      const variable = folderId + '_header_' + normalized;
      variables.push({ key: variable, value });
      return { key: normalized, value: '{{' + variable + '}}' };
    }).sort((a, b) => a.key.localeCompare(b.key));
    const env = {
      id: generateEnvironmentId(),
      title: group.name + (index === 0 ? ' A' : ' B'),
      color: index === 0 ? '#3b82f6' : '#f97316',
      variables,
    };
    environments.push(env);
    const signature = JSON.stringify([source.method, source.body, header]);
    if (signature === baselineTemplate) {
      requestIds.push(requestIds[0]);
    } else {
      const templateUrl = '{{' + urlKey + '}}';
      collection = addRequestToCollection(collection, source.method, templateUrl, header, source.body, null, folderId);
      const requestId = collection.item[0].item[0].id;
      const name = source.method + (index === 0 ? ' request' : ' comparison request');
      collection = renameRequestInCollection(collection, requestId, name);
      requestIds.push(requestId);
    }
    if (index === 0) baselineTemplate = signature;
  }
  dispatch(environmentActions.setEnvironments([...state.environment.environments, ...environments]));
  dispatch(actions.setCollection(collection));
  return {
    folderId,
    state: 'prepared',
    baseline: { environmentId: environments[0].id, requestId: requestIds[0] },
    comparison: { environmentId: environments[1].id, requestId: requestIds[1] },
  };
}

export async function importCollection({ source, format, folderId }: Input<'import_collection'>, signal: AbortSignal) {
  if (format === 'curl') {
    check(source.length <= 200000, 'Specify a cURL command up to 200000 characters.');
    if (folderId) folder(folderId);
    const { url, method, headers, body } = extractCurl(source);
    const header = headersToPostmanFormat(headers);
    checkTemplate({ url, method, header, body });
    signal.throwIfAborted();

    const newFolderId = generateFolderId();
    const collection = addFolderToCollection(getState().collection.data, 'cURL import', folderId, newFolderId);
    const updated = addRequestToCollection(collection, method, url, header, body ?? {}, null, newFolderId);
    dispatch(actions.setCollection(updated));
    const imported = folder(newFolderId);
    return {
      folderId: imported.id,
      folderName: imported.name,
      requestId: imported.item[0].id,
      nextTool: 'rentgen_send_request',
      testingTool: 'rentgen_run_tests',
    };
  }
  let folders: PostmanFolder[];
  if (format === 'postman') {
    const data = JSON.parse(source);
    check(validatePostmanCollection(data).valid, 'Expected Postman v2.1 JSON.');
    folders = postmanToRentgen(data).item;
  } else {
    const url = isHttpUrl(source) ? source : undefined;
    const data = url ? await fetchOpenApiSchema(url, signal) : JSON.parse(source);
    check(isOpenApiSchema(data), 'Expected OpenAPI JSON or a valid OpenAPI URL.');
    folders = [openApiToFolder(data, url)];
  }
  signal.throwIfAborted();
  const requests = collectRequests(folders);
  check(requests.length, 'No endpoints found.');
  requests.forEach((item) => checkTemplate(item.request));
  const folderIds = folders.map((group) => {
    dispatch(actions.importFolder(group));
    return getState().collection.data.item[0].id;
  });
  return { folderIds, requests: requests.length, nextTool: 'rentgen_send_request', testingTool: 'rentgen_run_tests' };
}

export function exportCollection({ folderId, offset }: Input<'export_collection'>) {
  const data = getState().collection.data;
  const collection = redact(folderId ? { ...data, item: [folder(folderId)] } : data);
  return textPage(JSON.stringify(rentgenToPostman(collection)), offset);
}
