import type { Command, Input, Reply, ToolName } from 'shared/mcp';
import { HttpRequest, HttpResponse } from 'shared/types/http';
import { connectWebSocket, disconnectWebSocket, sendWebSocketMessage } from 'src/api/network';
import { cancelRequestRun, runRequest } from 'src/services/collectionRunner';
import { abortRequest, sendEditorRequest } from 'src/services/sendEditorRequest';
import { getResponseWarnings } from 'src/services/warnings';
import { store } from 'src/store';
import { trackPersistence } from 'src/store/middleware/listenerMiddleware';
import { selectActiveAiProvider, selectIsRunningAnyTests } from 'src/store/selectors';
import { collectionActions } from 'src/store/slices/collectionSlice';
import { environmentActions } from 'src/store/slices/environmentSlice';
import { websocketActions } from 'src/store/slices/websocketSlice';
import { extractStatusCode } from 'src/utils/http';
import {
  createRequest,
  deleteItem,
  exportCollection,
  getRequest,
  importCollection,
  listCollection,
  moveItem,
  prepareRegression,
  updateRequest,
} from './collection';
import {
  check,
  CommandError,
  editor,
  environment,
  folder,
  page,
  redact,
  resolveRequest,
  saved,
  textPage,
  validateHttp,
} from './common';
import {
  configureEvaluation,
  listEnvironments,
  saveEnvironment,
  setDynamicVariable,
  setMappings,
} from './configuration';
import {
  activeRunId,
  cancelRun,
  selectForCompare,
  compareWithSelected,
  exportReport,
  getRun,
  reviewRun,
  getTestResults,
  selectTarget,
  startAi,
  startEvaluation,
  startFolder,
  startTests,
} from './runs';
import { baselineEnvironments, baselineUrls, getMappingReview } from './mappingReview';

const { getState, dispatch } = store;
const readOnly = new Set<ToolName>([
  'status',
  'list_collection',
  'get_request',
  'get_response',
  'list_environments',
  'list_history',
  'get_test_results',
  'websocket_messages',
  'get_run',
  'review_run',
  'export_report',
  'export_collection',
]);
let inFlight: { id: string; controller: AbortController } | undefined;

function busy() {
  const state = getState();
  return !!(
    inFlight ||
    activeRunId() ||
    state.collectionRun.runningFolderId ||
    state.collectionRun.runningRequestIds.length ||
    state.request.isSending ||
    state.preEvaluation.isRunning ||
    selectIsRunningAnyTests(state) ||
    state.tests.isLargePayloadTestRunning ||
    state.tests.isLoadTestRunning
  );
}

function status() {
  const { collection, environment, request, websocket } = getState();
  const provider = selectActiveAiProvider(getState());
  return {
    requestId: collection.selectedRequestId,
    folderId: collection.selectedFolderId,
    environmentId: environment.selectedEnvironmentId,
    editor: { method: request.method, url: request.url, mode: request.mode },
    busy: busy(),
    activeRunId: activeRunId(),
    websocketConnected: websocket.connected,
    testingTool: 'rentgen_run_tests',
    testingWorkflow: [
      'rentgen_send_request',
      'rentgen_get_request',
      'rentgen_run_tests',
      'rentgen_get_run',
      'rentgen_get_test_results',
    ],
    aiProvider: provider ? { type: provider.type, model: provider.model } : null,
  };
}

function responseBody(response: HttpResponse, offset = 0) {
  const body = redact(response.body);
  return textPage(typeof body === 'string' ? body : JSON.stringify(body ?? null), offset);
}

async function send({ requestId, environmentId, includeBody }: Input<'send_request'>, signal: AbortSignal) {
  const id = requestId ?? getState().collection.selectedRequestId;
  const env = environment(environmentId);
  let sentUrl: string | undefined;
  const options = {
    environment: env,
    validate(request: HttpRequest) {
      validateHttp(request);
      sentUrl = request.url;
    },
  };
  if (requestId) saved(requestId);
  const abort = () => (requestId ? cancelRequestRun(requestId) : abortRequest());
  signal.addEventListener('abort', abort, { once: true });
  try {
    let response: HttpResponse | null | undefined;
    if (requestId) {
      await runRequest(requestId, options);
      response = getState().collectionRun.results[requestId]?.response;
    } else {
      check(getState().request.mode === 'HTTP', 'Use rentgen_websocket for WebSocket requests.');
      response = await sendEditorRequest(options);
    }
    check(response, 'No HTTP response. Check URL, environment and local file restrictions.');
    baselineEnvironments.set(response, env?.id ?? null);
    if (sentUrl) baselineUrls.set(response, sentUrl);
    const result = id && getState().collectionRun.results[id];
    return {
      requestId: id,
      environmentId: env?.id ?? null,
      generatedTestsStarted: false,
      status: response.status,
      statusCode: extractStatusCode(response),
      timeMs: response.time,
      headers: response.headers,
      warnings: result && result.response === response ? result.warnings : getResponseWarnings(response),
      body: includeBody === false ? undefined : responseBody(response),
      mappingReview: getMappingReview(requestId),
    };
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

function socket(args: Input<'websocket'>) {
  const connected = getState().websocket.connected;
  if (args.action === 'connect') {
    check(!connected, 'Disconnect the active WebSocket first.');
    const { url, headers } = resolveRequest(args.requestId ? saved(args.requestId).request : editor());
    check(URL.canParse(url) && /^wss?:\/\//i.test(url) && !new URL(url).hash, 'Expected a WebSocket URL.');
    connectWebSocket({ url, headers });
  } else if (args.action === 'disconnect') disconnectWebSocket();
  else {
    check(connected && args.message !== undefined, 'Connect first and supply message.');
    dispatch(websocketActions.handleWssSent({ data: args.message }));
    sendWebSocketMessage(args.message);
  }
  return { requested: args.action };
}

async function execute(command: Command, signal: AbortSignal): Promise<Record<string, unknown>> {
  const state = getState();
  const { name, args } = command;
  switch (name) {
    case 'status':
      return status();
    case 'list_collection':
      return listCollection(args);
    case 'open_request':
      return { requestId: selectTarget(args.requestId) };
    case 'get_test_results':
      return getTestResults(args);
    case 'get_request':
      return getRequest(args);
    case 'send_request':
      return send(args, signal);
    case 'get_response': {
      if (args.requestId) saved(args.requestId);
      const response = args.requestId
        ? state.collectionRun.results[args.requestId]?.response
        : state.response.httpResponse;
      check(response, 'No response recorded. Send the request first.');
      return {
        status: response.status,
        timeMs: response.time,
        headers: response.headers,
        body: responseBody(response, args.offset),
      };
    }
    case 'create_folder': {
      if (args.parentId) folder(args.parentId);
      const { id } = dispatch(collectionActions.addFolder(args)).payload;
      return { folderId: id, name: folder(id).name };
    }
    case 'rename_folder': {
      folder(args.folderId);
      dispatch(collectionActions.renameFolder({ folderId: args.folderId, newName: args.name }));
      return { folderId: args.folderId, name: folder(args.folderId).name };
    }
    case 'move_item':
      return moveItem(args);
    case 'delete_item':
      return deleteItem(args);
    case 'create_request':
      return createRequest(
        args.folderId,
        { url: args.url, method: args.method, header: args.headers ?? [], body: args.body },
        args.name,
      );
    case 'update_request':
      return updateRequest(args);
    case 'prepare_regression':
      return prepareRegression(args);
    case 'select_for_compare':
      return selectForCompare(args);
    case 'compare_with_selected':
      return compareWithSelected(args);
    case 'import_collection':
      return importCollection(args, signal);
    case 'export_collection':
      return exportCollection(args);
    case 'list_environments':
      return listEnvironments();
    case 'save_environment':
      return saveEnvironment(args);
    case 'select_environment': {
      environment(args.environmentId);
      dispatch(environmentActions.selectEnvironment(args.environmentId));
      return { environmentId: args.environmentId };
    }
    case 'set_dynamic_variable':
      return setDynamicVariable(args);
    case 'set_mappings':
      return setMappings(args);
    case 'configure_pre_evaluation':
      return configureEvaluation(args);
    case 'run_folder':
      return startFolder(args);
    case 'run_tests':
      return startTests(args);
    case 'run_pre_evaluation':
      return startEvaluation(args);
    case 'generate_ai_tests':
    case 'run_ai_test':
      return startAi(args, signal);
    case 'review_run':
      return reviewRun(args);
    case 'get_run':
      return getRun(args);
    case 'cancel_run':
      return cancelRun(args.runId);
    case 'export_report':
      return exportReport(args);
    case 'list_history':
      return page(
        state.history.entries.map(({ id, method, url, timestamp }) => ({ id, method, url, timestamp })),
        args,
      );
    case 'websocket':
      return socket(args);
    case 'websocket_messages':
      return { connected: state.websocket.connected, ...page(state.websocket.messages, args) };
  }
}

export function cancelCall(id: string | null) {
  if (!id || id === inFlight?.id) inFlight?.controller.abort();
  const runId = activeRunId();
  if (!id && runId) cancelRun(runId);
}

export async function handleCommand(id: string, command: Command): Promise<Reply> {
  const exclusive = !readOnly.has(command.name) && command.name !== 'cancel_run';
  if (exclusive && busy()) return { error: 'Rentgen is busy. Check rentgen_status before retrying.' };
  const controller = new AbortController();
  const flushPersistence = trackPersistence();
  if (exclusive) inFlight = { id, controller };
  try {
    const data = await execute(command, controller.signal);
    if (exclusive && !activeRunId() && !(await flushPersistence()))
      return { error: 'Changes applied in memory but saving failed. Check Rentgen before retrying.' };
    // Export pages are redacted before slicing to avoid exposing a credential spanning two pages.
    return { data: command.name === 'export_report' || command.name === 'export_collection' ? data : redact(data) };
  } catch (error) {
    return {
      error: error instanceof CommandError ? error.message : 'Command failed. Check the input and Rentgen state.',
    };
  } finally {
    if (inFlight?.id === id) inFlight = undefined;
  }
}
