import { Environment } from 'shared/types/environment';
import { HttpRequest } from 'shared/types/http';
import { RESPONSE_STATUS_LABEL, isSuccessStatus } from 'shared/responseStatus';
import { RequestParameters } from 'shared/types/testing';
import { generateHistoryId } from 'shared/utils/id';
import { sendHttp } from 'src/api/network';
import { getResponseWarnings } from 'src/services/warnings';
import { store } from 'src/store';
import {
  selectBody,
  selectDynamicVariables,
  selectHeaders,
  selectHistoryEnabled,
  selectMappings,
  selectMethod,
  selectSelectedEnvironment,
  selectSelectedRequestId,
  selectTestEngineConfiguration,
  selectUrl,
} from 'src/store/selectors';
import { collectionRunActions } from 'src/store/slices/collectionRunSlice';
import { historyActions } from 'src/store/slices/historySlice';
import { modalsActions } from 'src/store/slices/modalsSlice';
import { requestActions } from 'src/store/slices/requestSlice';
import { responseActions } from 'src/store/slices/responseSlice';
import { extractRequestParameters } from 'src/test-engine/parameters';
import { extractDynamicVariables } from 'src/utils/dynamicVariable';
import { substituteRequestVariables } from 'src/utils/environment';
import { createHttpRequest, extractStatusCode } from 'src/utils/http';

let activeController: AbortController | null = null;

const { dispatch } = store;

export function abortRequest() {
  activeController?.abort();
}

export async function sendEditorRequest(options?: {
  environment: Environment | null;
  validate: (request: HttpRequest) => void;
}) {
  activeController?.abort();
  const controller = new AbortController();
  activeController = controller;

  const state = store.getState();
  const body = selectBody(state);
  const dynamicVariables = selectDynamicVariables(state);
  const headers = selectHeaders(state);
  const historyEnabled = selectHistoryEnabled(state);
  const mappings = selectMappings(state);
  const method = selectMethod(state);
  const selectedEnvironment = options ? options.environment : selectSelectedEnvironment(state);
  const selectedRequestId = selectSelectedRequestId(state);
  const testEngineConfiguration = selectTestEngineConfiguration(state);
  const url = selectUrl(state);

  dispatch(requestActions.setIsSending(true));

  const historyEntry = {
    body,
    headers,
    id: generateHistoryId(),
    method,
    timestamp: Date.now(),
    url,
  };

  try {
    const {
      url: substitutedUrl,
      headers: substitutedHeaders,
      body: substitutedBody,
    } = substituteRequestVariables(body, selectedEnvironment, dynamicVariables, headers, testEngineConfiguration, url);
    const request = createHttpRequest(substitutedBody, substitutedHeaders, method, substitutedUrl);
    options?.validate(request);
    const response = await sendHttp(request, controller.signal);
    const status = extractStatusCode(response);

    const current = store.getState();
    if (
      controller !== activeController ||
      current.collection.selectedRequestId !== selectedRequestId ||
      current.request.url !== url ||
      current.request.body !== body ||
      current.request.method !== method ||
      current.request.headers !== headers
    )
      return response;
    dispatch(responseActions.setResponse(response));

    let bodyParameters: RequestParameters = {};
    let queryParameters: RequestParameters = {};

    if (isSuccessStatus(status)) {
      ({ bodyParameters, queryParameters } = extractRequestParameters(
        substitutedBody,
        substitutedUrl,
        selectedRequestId ? mappings[selectedRequestId] : undefined,
        testEngineConfiguration,
      ));

      if (!options && localStorage.getItem('sendHttpSuccessModalDoNotShowAgain') !== 'true')
        dispatch(modalsActions.openSendHttpSuccessModal());
    }

    dispatch(requestActions.setBodyParameters(bodyParameters));
    dispatch(requestActions.setQueryParameters(queryParameters));

    if (selectedRequestId)
      dispatch(
        collectionRunActions.addResult({
          requestId: selectedRequestId,
          status,
          response,
          bodyParameters,
          queryParameters,
          error: null,
          warnings: getResponseWarnings(
            response,
            extractDynamicVariables(dynamicVariables, selectedRequestId, response),
          ),
        }),
      );
    return response;
  } catch (error) {
    if (options) throw error;
    dispatch(
      responseActions.setResponse({
        status: RESPONSE_STATUS_LABEL.NETWORK_ERROR,
        body: String(error),
        headers: {},
        time: 0,
      }),
    );
  } finally {
    if (activeController === controller) {
      dispatch(requestActions.setIsSending(false));
      activeController = null;
    }
    if (historyEnabled) dispatch(historyActions.addEntry(historyEntry));
  }
}
