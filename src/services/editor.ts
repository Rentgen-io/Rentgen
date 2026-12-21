import { Method } from 'axios';
import {
  selectAllEvaluationReports,
  selectAllTestResults,
  selectCollectionData,
  selectCollectionRunResults,
  selectIsComparingTestResults,
} from 'src/store/selectors';
import { disconnectWebSocket } from 'src/api/network';
import { store } from 'src/store';
import { collectionActions } from 'src/store/slices/collectionSlice';
import { preEvaluationActions } from 'src/store/slices/preEvaluationSlice';
import { requestActions } from 'src/store/slices/requestSlice';
import { responseActions } from 'src/store/slices/responseSlice';
import { testsActions } from 'src/store/slices/testsSlice';
import { websocketActions } from 'src/store/slices/websocketSlice';
import { abortAllTestRuns, abortPreEvaluation } from 'src/test-engine';
import { findFolderIdByRequestId, findRequestById } from 'src/utils/collection';

const { dispatch } = store;

export function resetEditor(clearSelection = true) {
  abortAllTestRuns();
  dispatch(testsActions.resetTests());
  abortPreEvaluation();
  dispatch(preEvaluationActions.resetPreEvaluation());

  dispatch(requestActions.resetRequest());
  dispatch(responseActions.clearResponse());

  disconnectWebSocket();
  dispatch(websocketActions.clearMessages());
  dispatch(websocketActions.setConnected(false));

  if (clearSelection) dispatch(collectionActions.selectRequest(null));
}

export function openRequest(requestId: string, reload = false) {
  // Snapshot the saved results before resetting the editor.
  const state = store.getState();
  const collection = selectCollectionData(state);
  const folderId = findFolderIdByRequestId(collection, requestId);
  const isComparingTestResults = selectIsComparingTestResults(state);

  const runResult = selectCollectionRunResults(state)[requestId];
  if (!reload && state.collection.selectedRequestId === requestId) {
    if (folderId) dispatch(collectionActions.selectFolder(folderId));
    if (isComparingTestResults) dispatch(testsActions.clearResultsToCompare());

    return;
  }

  const savedRequest = findRequestById(collection, requestId);
  if (!savedRequest) return;

  const evaluationReport = selectAllEvaluationReports(state)[requestId];
  const requestTestResults = selectAllTestResults(state)[requestId];

  resetEditor(false);
  dispatch(collectionActions.selectRequest(requestId));
  if (folderId) dispatch(collectionActions.selectFolder(folderId));

  if (runResult?.response) {
    dispatch(responseActions.restoreResponse(runResult.response));
    dispatch(requestActions.setBodyParameters(runResult.bodyParameters || {}));
    dispatch(requestActions.setQueryParameters(runResult.queryParameters || {}));
  }

  if (requestTestResults) {
    dispatch(testsActions.setCount(requestTestResults.count));
    dispatch(testsActions.setTimestamp(requestTestResults.timestamp));
    dispatch(
      testsActions.setAiTests({
        overview: requestTestResults.aiOverview ?? null,
        results: requestTestResults.aiTests ?? [],
        usage: requestTestResults.aiUsage ?? null,
      }),
    );
    dispatch(testsActions.setCrudTests(requestTestResults.crudTests));
    dispatch(testsActions.setDataDrivenTests(requestTestResults.dataDrivenTests));
    dispatch(testsActions.setPerformanceTests(requestTestResults.performanceTests));
    dispatch(testsActions.setSecurityTests(requestTestResults.securityTests));
    dispatch(testsActions.setOptions(requestTestResults.testOptions));
  }

  const { request } = savedRequest;

  dispatch(
    requestActions.setMode(request.url.startsWith('ws://') || request.url.startsWith('wss://') ? 'WSS' : 'HTTP'),
  );
  dispatch(requestActions.setMethod(request.method as Method));
  dispatch(requestActions.setUrl(request.url));
  dispatch(requestActions.setHeaders(request.header));
  dispatch(requestActions.setBody(request.body ?? {}));

  if (savedRequest.preEvaluation) dispatch(preEvaluationActions.setPreEvaluation(savedRequest.preEvaluation));
  if (evaluationReport) dispatch(preEvaluationActions.setEvaluationReport(evaluationReport));
  if (isComparingTestResults) dispatch(testsActions.clearResultsToCompare());
}
