import { isSuccessStatus } from 'shared/responseStatus';
import { HttpRequest } from 'shared/types/http';
import { EvaluationReport, EvaluationResult } from 'shared/types/pre-evaluation';
import { sendHttp } from 'src/api/network';
import { DEFAULT_PRE_EVALUATION } from 'src/constants/pre-evaluation';
import i18n from 'src/i18n';
import { store } from 'src/store';
import {
  selectBody,
  selectDynamicVariables,
  selectHeaders,
  selectMethod,
  selectPreEvaluation,
  selectPreEvaluationError,
  selectPreEvaluationTotalRuns,
  selectSelectedEnvironment,
  selectSelectedRequestId,
  selectTestEngineConfiguration,
  selectUrl,
} from 'src/store/selectors';
import { preEvaluationActions } from 'src/store/slices/preEvaluationSlice';
import { substituteRequestVariables } from 'src/utils/environment';
import { extractStatusCode } from 'src/utils/http';
import { getByJsonPointer, parseJsonObject, setByJsonPointer } from 'src/utils/object';
import { evaluate } from 'src/utils/pre-evaluation';

/*
 * Drives pre-evaluation runs through the store. Not a hook: the request and settings are read from the store when a run
 * starts, so components only select the state they show (settings, progress, report).
 */

const { dispatch } = store;
const { t } = i18n;

let activeController: AbortController | null = null;

/**
 * Aborts and forgets the running pre-evaluation: it ends without a report (unlike stopPreEvaluation), for when the
 * request is being reset (see useReset).
 */
export function abortPreEvaluation() {
  activeController?.abort();
  activeController = null;
}

/** Stops the running pre-evaluation: it ends with a report of the runs done so far. */
export function stopPreEvaluation() {
  activeController?.abort();
}

/** Throws (with a translated message) when the pre-evaluation can't start. */
export async function executePreEvaluation() {
  const state = store.getState();
  const preEvaluation = selectPreEvaluation(state) ?? DEFAULT_PRE_EVALUATION;
  const method = selectMethod(state);
  const selectedRequestId = selectSelectedRequestId(state);
  const validationError = selectPreEvaluationError(state);

  if (validationError) throw new Error(t(validationError.key, validationError.values));

  const {
    url: substitutedUrl,
    headers: substitutedHeaders,
    body: substitutedBody,
  } = substituteRequestVariables(
    selectBody(state),
    selectSelectedEnvironment(state),
    selectDynamicVariables(state),
    selectHeaders(state),
    selectTestEngineConfiguration(state),
    selectUrl(state),
  );

  activeController?.abort();
  const controller = new AbortController();
  activeController = controller;

  const report: EvaluationReport = {
    startedAt: new Date().toISOString(),
    planned: selectPreEvaluationTotalRuns(state),
    results: [],
  };

  try {
    dispatch(preEvaluationActions.startPreEvaluation());

    for (const question of preEvaluation.questions) {
      for (let iteration = 1; iteration <= preEvaluation.iterations; iteration++) {
        if (controller.signal.aborted) break;

        const request: HttpRequest = {
          url: substitutedUrl,
          method,
          headers: substitutedHeaders,
          body: setByJsonPointer(substitutedBody, preEvaluation.promptPath, question.prompt),
        };
        const result: EvaluationResult = {
          iteration,
          prompt: question.prompt,
          questionId: question.id,
          reasons: [],
          request,
          response: null,
        };

        try {
          const response = await sendHttp(request, controller.signal);
          if (controller.signal.aborted) break;

          result.response = response;

          const statusCode = extractStatusCode(response);
          if (!isSuccessStatus(statusCode)) result.reasons.push(t('preEvaluation.httpError', { statusCode }));

          const responseBody = response.body;
          const text = preEvaluation.responsePath
            ? getByJsonPointer(parseJsonObject(responseBody), preEvaluation.responsePath)
            : responseBody;
          if (preEvaluation.responsePath && typeof text !== 'string')
            result.reasons.push(t('preEvaluation.responseTextFieldMissing'));
          else
            result.reasons.push(
              ...evaluate(typeof text === 'string' ? text : (JSON.stringify(text) ?? ''), question).map(
                ({ key, values }) => t(key, values),
              ),
            );
        } catch (error) {
          if (controller.signal.aborted) break;

          result.reasons.push(error instanceof Error ? error.message : String(error));
        }

        report.results.push(result);
        dispatch(preEvaluationActions.setCurrentRun(report.results.length));
      }

      if (controller.signal.aborted) break;
    }

    report.finishedAt = new Date().toISOString();

    if (controller === activeController) dispatch(preEvaluationActions.setEvaluationReport(report));
    if (selectedRequestId)
      dispatch(preEvaluationActions.setRequestEvaluationReport({ report, requestId: selectedRequestId }));
    return report;
  } finally {
    if (controller === activeController) {
      activeController = null;
      dispatch(preEvaluationActions.setIsRunning(false));
    }
  }
}
