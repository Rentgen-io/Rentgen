import { Environment } from 'shared/types/environment';
import { HttpRequest } from 'shared/types/http';
import { isSuccessStatus } from 'shared/responseStatus';
import { PostmanItem } from 'shared/types/postman';
import { collectRequests } from 'shared/utils/collection';
import { sendHttp } from 'src/api/network';
import { getResponseWarnings } from 'src/services/warnings';
import { store } from 'src/store';
import type { CollectionRunResult } from 'src/store/slices/collectionRunSlice';
import {
  selectCollectionData,
  selectDynamicVariables,
  selectMappings,
  selectSelectedEnvironment,
  selectSelectedRequestId,
  selectTestEngineConfiguration,
} from 'src/store/selectors';
import { collectionRunActions } from 'src/store/slices/collectionRunSlice';
import { environmentActions } from 'src/store/slices/environmentSlice';
import { requestActions } from 'src/store/slices/requestSlice';
import { responseActions } from 'src/store/slices/responseSlice';
import { extractRequestParameters } from 'src/test-engine/parameters';
import { findFolderById, findRequestById } from 'src/utils/collection';
import { extractDynamicVariables } from 'src/utils/dynamicVariable';
import { substituteRequestVariables } from 'src/utils/environment';
import { createHttpRequest, extractStatusCode, isAbortedResponse } from 'src/utils/http';

const activeControllers = new Map<string, AbortController>();

// Module-level (like activeControllers), not a useRef: the folder row may remount during a run (e.g. when searching),
// and the cancel must still reach the running loop. A token per run, so a cancelled loop can't affect a newer run.
// requestIds scope the cancel to the folder's own requests: single runs of requests in other folders keep running
let activeFolderRun: { cancelled: boolean; requestIds: string[] } | null = null;

interface RunOptions {
  environment?: Environment | null;
  validate?: (request: HttpRequest) => void;
  onResult?: (result: CollectionRunResult) => void;
}
const { dispatch } = store;

export function cancelFolderRun() {
  const requestIds = activeFolderRun?.requestIds ?? [];

  if (activeFolderRun) activeFolderRun.cancelled = true;
  activeFolderRun = null;

  requestIds.forEach((requestId) => {
    activeControllers.get(requestId)?.abort();
    activeControllers.delete(requestId);
  });

  dispatch(collectionRunActions.finishFolderRun(requestIds));
}

export function cancelRequestRun(requestId: string) {
  activeControllers.get(requestId)?.abort();
  activeControllers.delete(requestId);

  dispatch(collectionRunActions.finishRequestRun(requestId));
}

async function executeRequest(item: PostmanItem, options: RunOptions) {
  activeControllers.get(item.id)?.abort();
  const controller = new AbortController();
  activeControllers.set(item.id, controller);

  dispatch(collectionRunActions.startRequestRun(item.id));

  try {
    const { request } = item;
    const state = store.getState();
    const { body, headers, url } = substituteRequestVariables(
      request.body ?? {},
      options.environment === undefined ? selectSelectedEnvironment(state) : options.environment,
      selectDynamicVariables(state),
      request.header,
      selectTestEngineConfiguration(state),
      request.url,
    );

    const httpRequest = createHttpRequest(body, headers, request.method, url);
    options.validate?.(httpRequest);
    const response = await sendHttp(httpRequest, controller.signal);
    if (controller.signal.aborted && activeControllers.has(item.id) && activeControllers.get(item.id) !== controller)
      return;
    const status = extractStatusCode(response);

    // The state after the response: mappings, selection or variables may have changed while waiting for it
    const latestState = store.getState();
    const { bodyParameters, queryParameters } = isSuccessStatus(status)
      ? extractRequestParameters(
          body,
          url,
          selectMappings(latestState)[item.id],
          selectTestEngineConfiguration(latestState),
        )
      : { bodyParameters: {}, queryParameters: {} };

    if (selectSelectedRequestId(latestState) === item.id) {
      dispatch(responseActions.restoreResponse(response));
      dispatch(requestActions.setBodyParameters(bodyParameters));
      dispatch(requestActions.setQueryParameters(queryParameters));
    }

    dispatch(
      collectionRunActions.addResult({
        requestId: item.id,
        status,
        response,
        bodyParameters,
        queryParameters,
        error: null,
        warnings: isAbortedResponse(response)
          ? []
          : getResponseWarnings(
              response,
              extractDynamicVariables(selectDynamicVariables(latestState), item.id, response, (variable, value) =>
                dispatch(environmentActions.updateDynamicVariableValue({ id: variable.id, value })),
              ),
            ),
      }),
    );
  } catch (error) {
    dispatch(
      collectionRunActions.addResult({
        requestId: item.id,
        status: null,
        response: null,
        bodyParameters: {},
        queryParameters: {},
        error: String(error),
        warnings: [],
      }),
    );
  } finally {
    if (activeControllers.get(item.id) === controller) activeControllers.delete(item.id);
  }
}

export async function runFolder(folderId: string, options: RunOptions = {}) {
  const folder = findFolderById(selectCollectionData(store.getState()), folderId);
  const folderRequests = folder ? collectRequests(folder.item) : [];
  const requests = folderRequests.filter((item) => !item.muted);

  if (requests.length === 0) return;

  // Also the muted requests' results are cleared: their status doesn't belong to this run
  dispatch(collectionRunActions.clearFolderResults(folderRequests.map((item) => item.id)));

  const requestIds = requests.map((item) => item.id);
  const run = { cancelled: false, requestIds };
  activeFolderRun = run;

  dispatch(
    collectionRunActions.startFolderRun({
      folderId,
      totalRequests: requests.length,
    }),
  );

  try {
    for (const request of requests) {
      if (run.cancelled) break;
      const current = findRequestById(selectCollectionData(store.getState()), request.id);
      if (!current || current.muted) continue;

      await executeRequest(request, options);
      if (!run.cancelled) options.onResult?.(store.getState().collectionRun.results[request.id]);
    }
  } finally {
    // When cancelled, cancelFolderRun already finished the run (and a newer run may be in progress meanwhile)
    if (activeFolderRun === run) {
      activeFolderRun = null;
      dispatch(collectionRunActions.finishFolderRun(requestIds));
    }
  }
  return run.cancelled;
}

export async function runRequest(requestId: string, options: RunOptions = {}) {
  const item = findRequestById(selectCollectionData(store.getState()), requestId);
  if (!item) return;

  dispatch(collectionRunActions.clearFolderResults([item.id]));
  try {
    await executeRequest(item, options);
    options.onResult?.(store.getState().collectionRun.results[item.id]);
  } finally {
    dispatch(collectionRunActions.finishRequestRun(item.id));
  }
}
