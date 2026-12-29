import type { Input } from 'shared/mcp';
import { isSuccessStatus } from 'shared/responseStatus';
import { HttpResponse } from 'shared/types/http';
import { ExportReport, TestResults, TestStatus } from 'shared/types/testing';
import { collectRequests } from 'shared/utils/collection';
import { cancelFolderRun, runFolder } from 'src/services/collectionRunner';
import { openRequest } from 'src/services/editor';
import { store } from 'src/store';
import { trackPersistence } from 'src/store/middleware/listenerMiddleware';
import {
  selectActiveAiProvider,
  selectCurrentTestResults,
  selectIsResponseSuccessful,
  selectIsRunningAnyTests,
  selectPreEvaluationError,
  selectPreEvaluationTotalRuns,
} from 'src/store/selectors';
import { testsActions } from 'src/store/slices/testsSlice';
import { uiActions } from 'src/store/slices/uiSlice';
import {
  cancelAiTestsGeneration,
  cancelAllTests,
  executeAiTest,
  executeAiTestsGeneration,
  executeAllTests,
  executePreEvaluation,
  getMaskableFields,
  getSuggestedMaskedFields,
  stopPreEvaluation,
} from 'src/test-engine';
import { groupRunEvidence, formatRunReview, suiteReviewContext } from './runReview';
import { formatComparisonPage } from './comparisonFormat';
import { findComparisonIssues } from 'src/services/testComparison';
import { getEditorTestOptions } from 'src/services/testOptions';
import { buildReport, formatReport } from 'src/test-engine/reports/report-export';
import { verifyLicense } from 'src/utils/license';
import { guardEditor } from './collection';
import { baselineEnvironments, getMappingReview } from './mappingReview';
import { applyTestMappings } from './configuration';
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
  sensitive,
  textPage,
  validateHttp,
} from './common';

const { getState, dispatch } = store;
type Row = { failed: boolean; [key: string]: unknown };
type Job = {
  runId: string;
  kind: 'folder' | 'tests' | 'pre_evaluation' | 'ai_generation' | 'ai_test';
  target: string | null;
  state: 'running' | 'cancelling' | 'cancelled' | 'completed' | 'failed';
  rows: Row[];
  total: number;
  cancel: () => void;
  report?: ExportReport;
  overview?: unknown;
  error?: string;
  mappingNotes?: string[];
  evidence?: ReturnType<typeof groupRunEvidence>;
};
// Associate the immutable suite with its run without retaining another copy of test payloads.
const comparisonRuns = new WeakMap<TestResults['dataDrivenTests'], { runId: string; response: HttpResponse | null }>();
const jobs = new Map<string, Job>();
let active: Job | undefined;
export const activeRunId = () => active?.runId ?? null;

function start(kind: Job['kind'], target: string | null, cancel: () => void, work: (job: Job) => Promise<void>) {
  check(!active, 'A job is already running.');
  const runId = crypto.randomUUID();
  const job: Job = { kind, target, runId, cancel, rows: [], total: 0, state: 'running' };
  active = job;
  jobs.set(runId, job);
  if (jobs.size > 10) jobs.delete(jobs.keys().next().value!);
  const flushPersistence = trackPersistence();
  void work(job)
    .then(async () => {
      if (!(await flushPersistence())) throw new CommandError('Disk write failed. Check Rentgen before retrying.');
      job.state = job.state === 'cancelling' ? 'cancelled' : 'completed';
    })
    .catch((error) => {
      if (job.state === 'cancelling') job.state = 'cancelled';
      else {
        job.state = 'failed';
        job.error = error instanceof CommandError ? error.message : 'Run failed. Check Rentgen.';
      }
    })
    .finally(() => {
      active = undefined;
    });
  return { runId, kind, target };
}

export function getRun({ runId, failuresOnly, ...paging }: Input<'get_run'>) {
  const job = jobs.get(runId);
  check(job, 'Unknown or expired runId.');
  const { kind, state, rows, target, overview, error } = job;
  let current = rows.length;
  let planned = job.total || current;
  if (state === 'running') {
    if (kind === 'tests') {
      current = getState().tests.currentTest;
      planned = getState().tests.count;
    }
    if (kind === 'pre_evaluation') current = getState().preEvaluation.currentRun;
  }
  const failures = rows.filter((row) => row.failed);
  return {
    runId,
    kind,
    target,
    state,
    current,
    planned,
    failed: failures.length,
    error,
    overview,
    summary: state === 'completed' && job.report ? suiteSummary(job.report) : undefined,
    nextTool: state === 'completed' && kind === 'tests' ? 'rentgen_review_run' : undefined,
    mappingNotes: job.mappingNotes,
    ...page(failuresOnly ? failures : rows, paging),
  };
}

export function reviewRun({ runId, review, ...paging }: Input<'review_run'>) {
  const job = jobs.get(runId);
  check(
    job?.kind === 'tests' && job.state === 'completed' && job.evidence && job.report,
    'A completed Generate & Run job is required for a defect report.',
  );
  const summary = suiteSummary(job.report);
  if (!review)
    return {
      runId,
      state: 'review_required',
      summary,
      suiteContext: suiteReviewContext(job.report.suites),
      ...page(job.evidence, paging),
    };
  return {
    runId,
    state: 'reviewed',
    summary,
    ...formatRunReview(job.evidence, summary, review, paging),
  };
}

export function cancelRun(runId: string) {
  check(active?.runId === runId, 'That job is not active.');
  if (active.state === 'running') {
    active.state = 'cancelling';
    active.cancel();
  }
  return { runId, state: active.state };
}

export function exportReport({ runId, format, offset }: Input<'export_report'>) {
  const job = jobs.get(runId);
  check(job?.state === 'completed' && job.report, 'A completed test run is required.');
  return textPage(formatReport(job.report, format).content, offset);
}

export function startFolder({ folderId, environmentId }: Input<'run_folder'>) {
  const requests = collectRequests(folder(folderId).item).filter((item) => !item.muted);
  check(requests.length, 'Folder is empty or all requests are muted.');
  const env = environment(environmentId);
  return start('folder', folderId, cancelFolderRun, async (job) => {
    job.total = requests.length;
    const cancelled = await runFolder(folderId, {
      environment: env,
      validate: validateHttp,
      onResult: (result) => {
        if (result.response) baselineEnvironments.set(result.response, env?.id ?? null);
        job.rows.push({
          requestId: result.requestId,
          status: result.response?.status ?? 'Error',
          timeMs: result.response?.time,
          warnings: result.warnings,
          failed: !isSuccessStatus(result.status ?? 0),
        });
      },
    });
    if (cancelled) job.state = 'cancelling';
  });
}

export function selectTarget(requestId?: string) {
  if (requestId) {
    saved(requestId);
    guardEditor();
    openRequest(requestId);
  }
  return getState().collection.selectedRequestId;
}

function boundedTestValue(name: string, value: unknown) {
  const safe = sensitive.test(name) ? '[REDACTED]' : redact(value);
  const text = typeof safe === 'string' ? safe : JSON.stringify(safe);
  return text && text.length > 2000 ? text.slice(0, 2000) + ' [truncated]' : safe;
}

function testRows(report: ExportReport) {
  return report.suites.flatMap((suite) =>
    suite.tests.map(({ name, actual, expected, status, value }) => ({
      suite: suite.name,
      name,
      value: boundedTestValue(name, value),
      status,
      actual,
      expected,
      failed: [TestStatus.Fail, TestStatus.FailNoResponse, TestStatus.Bug].includes(status),
    })),
  );
}

function suiteSummary(report: ExportReport) {
  return report.suites.map(({ name, summary }) => ({ name, ...summary }));
}

export function getTestResults({ requestId, failuresOnly, ...paging }: Input<'get_test_results'>) {
  if (requestId) saved(requestId);
  const state = getState();
  const results = requestId ? state.tests.results[requestId] : selectCurrentTestResults(state);
  check(results?.testOptions, 'No test results available. Run tests first.');
  const report = buildReport(results, null);
  const rows = testRows(report);
  return {
    requestId: requestId ?? state.collection.selectedRequestId,
    summary: suiteSummary(report),
    timestamp: results.timestamp,
    ...page(failuresOnly ? rows.filter((row) => row.failed) : rows, paging),
  };
}

function currentComparisonResult(runId?: string) {
  const state = getState();
  const results = selectCurrentTestResults(state);
  check(results?.testOptions, 'No test results in the current editor.');
  const completed = comparisonRuns.get(results.dataDrivenTests);
  if (runId) {
    check(
      completed?.runId === runId && jobs.get(runId)?.state === 'completed',
      'The requested completed run is not displayed in the editor.',
    );
  }
  return { results, completed };
}

export function selectForCompare({ runId }: Input<'select_for_compare'>) {
  const { results, completed } = currentComparisonResult(runId);
  const response = completed ? completed.response : getState().response.httpResponse;
  check(response, 'The baseline response is unavailable.');
  dispatch(testsActions.clearResultsToCompare());
  dispatch(testsActions.addResultToCompare(results));
  dispatch(testsActions.setCompareResponse(response));
  return { selected: true, runId: completed?.runId, timestamp: results.timestamp };
}

export function compareWithSelected({ runId, ...paging }: Input<'compare_with_selected'>) {
  const { results, completed } = currentComparisonResult(runId);
  const [baseline, previousCandidate] = getState().tests.resultsToCompare;
  check(baseline && getState().tests.compareResponse, 'Select a baseline first.');
  check(baseline.dataDrivenTests !== results.dataDrivenTests, 'The selected baseline is still displayed.');
  check(
    !previousCandidate || previousCandidate.dataDrivenTests === results.dataDrivenTests,
    'Select a new baseline before comparing a different pair.',
  );
  const findings = findComparisonIssues([baseline, results]);
  const resultPage = page(findings, paging);
  const items = resultPage.items.map(({ name, issue }) => ({
    name: sensitive.test(name) ? name.split(' (value:')[0] : name,
    issue,
  }));
  if (!previousCandidate) dispatch(testsActions.addResultToCompare(results));
  return {
    state: 'compared',
    displayMarkdown: formatComparisonPage(redact(items), resultPage.total, paging.offset),
    baselineRunId: comparisonRuns.get(baseline.dataDrivenTests)?.runId,
    comparisonRunId: completed?.runId,
    baselineTimestamp: baseline.timestamp,
    comparisonTimestamp: results.timestamp,
    ...resultPage,
    items,
  };
}

function recordTests(job: Job, results: TestResults, response: HttpResponse | null) {
  // Retain a bounded report for the agent, not a second copy of every HTTP payload.
  const report = buildReport(results, response);
  const rows = testRows(report);
  job.rows = rows;
  if (job.kind === 'tests') job.evidence = groupRunEvidence(rows);
  report.suites = report.suites.map((suite) => ({
    ...suite,
    tests: suite.tests.map((test) => ({
      ...test,
      request: null,
      response: null,
      value: undefined,
      actual: String(test.actual ?? '').slice(0, 2000),
      expected: String(test.expected ?? '').slice(0, 2000),
    })),
  }));
  if (response && JSON.stringify(response.body).length > 16000)
    report.lastHttpResponse = { ...response, body: '[See rentgen_get_response]' };
  job.report = redact(report);
  comparisonRuns.set(results.dataDrivenTests, { runId: job.runId, response });
  job.overview = redact(results.aiOverview);
}

export function startTests({ requestId, fields }: Input<'run_tests'>) {
  const id = selectTarget(requestId);
  const state = getState();
  const response = state.response.httpResponse;
  check(response && selectIsResponseSuccessful(state), 'Send the request successfully before starting tests.');
  check(
    !baselineEnvironments.has(response) ||
      baselineEnvironments.get(response) === state.environment.selectedEnvironmentId,
    'Select the environment used for the successful request before starting tests.',
  );
  if (fields) applyTestMappings(requestId, fields, true);
  const review = getMappingReview(requestId);
  check(review.state !== 'baseline_required','Send the request successfully before starting tests.');
  if (review.state === 'mapping_review_required')
    return {
      state: 'mapping_review_required',
      requestId: id,
      mappingReview: review,
      nextTool: 'rentgen_run_tests',
      message:
        'No tests started. Review all fields and resubmit them in run_tests.fields.',
    };
  const options = getEditorTestOptions(getState());
  validateHttp(options);
  dispatch(uiActions.setTestingModeActiveTab('apiTesting'));
  dispatch(uiActions.setTestsActiveTab('security'));
  const run = start('tests', id, cancelAllTests, async (job) => {
    job.mappingNotes = review.scopeNotes;
    try {
      const completed = await executeAllTests(options);
      if (!completed || getState().collection.selectedRequestId !== id) {
        job.state = 'cancelling';
        return;
      }
      const result = selectCurrentTestResults(getState());
      check(result, 'No test results available.');
      recordTests(job, result, response);
    } catch (error) {
      dispatch(testsActions.cancelAllTests());
      throw error;
    }
  });
  return { ...run, mappingNotes: review.scopeNotes };
}

export function startEvaluation({ requestId }: Input<'run_pre_evaluation'>) {
  const id = selectTarget(requestId);
  const state = getState();
  const error = selectPreEvaluationError(state);
  check(!error, error?.key ?? 'Invalid pre-evaluation.');
  validateHttp(resolveRequest(editor()));
  dispatch(uiActions.setTestingModeActiveTab('preEvaluation'));
  return start('pre_evaluation', id, stopPreEvaluation, async (job) => {
    job.total = selectPreEvaluationTotalRuns(state);
    const report = await executePreEvaluation();
    job.rows = report.results.map(({ iteration, prompt, questionId, reasons, response }) => ({
      iteration,
      prompt,
      questionId,
      reasons,
      status: response?.status,
      timeMs: response?.time,
      failed: reasons.length > 0,
    }));
    if (job.rows.length < job.total) job.state = 'cancelling';
  });
}

export async function startAi(args: Input<'generate_ai_tests'> | Input<'run_ai_test'>, signal: AbortSignal) {
  const license = getState().settings.ai.license;
  const initialSelection = getState().collection.selectedRequestId;
  const result = await verifyLicense(license?.key ?? null, { savedLicense: license });
  check(
    initialSelection === getState().collection.selectedRequestId &&
      !getState().request.isSending &&
      !getState().preEvaluation.isRunning &&
      !selectIsRunningAnyTests(getState()),
    'Request or run changed while validating the license.',
  );
  signal.throwIfAborted();
  check(
    result.valid && selectActiveAiProvider(getState()),
    'Configure Rentgen Pro and an active provider in AI settings.',
  );
  const id = selectTarget(args.requestId);
  const state = getState();
  const options = state.tests.testOptions;
  check(options && selectCurrentTestResults(state), 'Run deterministic tests first.');
  const response = state.response.httpResponse;
  const test = 'name' in args ? state.tests.aiTests.find((t) => t.name === args.name) : undefined;
  if ('name' in args) {
    check(test?.request, 'Review generated tests and use an exact test name.');
    validateHttp(test.request);
  }
  dispatch(uiActions.setTestingModeActiveTab('apiTesting'));
  dispatch(uiActions.setTestsActiveTab('ai'));
  return start(test ? 'ai_test' : 'ai_generation', id, test ? cancelAllTests : cancelAiTestsGeneration, async (job) => {
    if (test) await executeAiTest(test.name);
    else {
      const masks = new Set([
        ...getSuggestedMaskedFields(options.headers),
        ...('maskedFields' in args ? (args.maskedFields ?? []) : []),
      ]);
      for (const [field] of getMaskableFields(options)) if (sensitive.test(field)) masks.add(field);
      const generated = await executeAiTestsGeneration(options, [...masks]);
      check(generated, 'AI generation cancelled or failed. Check the provider in Rentgen.');
    }
    const current = selectCurrentTestResults(getState());
    check(current && getState().collection.selectedRequestId === id, 'Request changed during AI testing.');
    recordTests(job, current, response);
    job.rows = current.aiTests
      .filter((t) => !test || t.name === test.name)
      .map((t) => ({
        name: t.name,
        request: t.request,
        status: t.status,
        expected: t.expected,
        actual: t.actual,
        failed: [TestStatus.Fail, TestStatus.FailNoResponse, TestStatus.Bug].includes(t.status),
      }));
  });
}
