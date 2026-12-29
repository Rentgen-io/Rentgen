import type { Input } from 'shared/mcp';
import { MEDIAN_RESPONSE_TIME_TEST_NAME, NETWORK_SHARE_TEST_NAME, PING_LATENCY_TEST_NAME } from 'shared/testNames';
import { TestStatus, type ReportSuite, type TestResult } from 'shared/types/testing';
import i18n from 'src/i18n';
import { check, page, redact, sensitive } from './common';
import { tableCell } from './markdown';

type Observation = Pick<TestResult, 'name' | 'expected' | 'actual' | 'status'> & { suite: string; value?: unknown };
type Evidence = Omit<Observation, 'value'> & { id: number; count: number; inputKind?: string; examples: string[] };
type Review = NonNullable<Input<'review_run'>['review']>;
const candidates = [TestStatus.Bug, TestStatus.Fail, TestStatus.FailNoResponse, TestStatus.Warning];

export function suiteReviewContext(suites: Pick<ReportSuite, 'name' | 'tests'>[]) {
  // The retained report is already redacted. Share observations, never raw requests or responses.
  const checks = (suiteName: string) =>
    (suites.find(({ name }) => name === suiteName)?.tests ?? []).map(({ name, status, expected, actual }) => ({
      name, status, expected, actual,
    }));
  const security = checks('Security Tests');
  const performance = checks('Performance Insights');
  const statusOf = (name: string) => performance.find((row) => row.name === name)?.status;
  const ping = statusOf(PING_LATENCY_TEST_NAME);
  const median = statusOf(MEDIAN_RESPONSE_TIME_TEST_NAME);
  const share = statusOf(NETWORK_SHARE_TEST_NAME);
  const isSlow = (status?: TestStatus) => status === TestStatus.Fail || status === TestStatus.Warning;

  let timingAdvice: string;
  if (!performance.length) timingAdvice = 'No performance results were recorded.';
  else if (ping === TestStatus.Fail || isSlow(share))
    timingAdvice = 'Check the network or VPN and repeat from the same region as the test environment. Compare timings.';
  else if (ping === TestStatus.Pass && isSlow(median))
    timingAdvice = 'Ping passed but sequential API requests were slow. Recommend a controlled load test to see how response times change with concurrent users.';
  else if (ping !== TestStatus.Pass)
    timingAdvice = 'No usable ping measurement. If the API was slow, measure the network from the test environment before attributing the delay.';
  else timingAdvice = 'Explain the recorded measurements. A missing median or a zero with no timing samples cannot establish normal API latency.';
  return { security, performance, timingAdvice };
}

export function groupRunEvidence(rows: Observation[]): Evidence[] {
  const groups = new Map<string, Evidence>();
  for (const { suite, name, status, expected, actual, value } of rows) {
    if (!candidates.includes(status)) continue;
    // Keep distinct assertions, scopes and outcomes available for the agent's semantic review.
    const isField = /^(body|query)\./.test(name);
    let inputKind: string | undefined;
    if (isField) {
      if (value === null) inputKind = 'null';
      else if (typeof value === 'string' && !value.trim()) inputKind = 'blank';
      else inputKind = Array.isArray(value) ? 'array' : typeof value;
    }
    const key = JSON.stringify([suite, name, status, expected, actual, inputKind]);
    let group = groups.get(key);
    if (!group) {
      group = { id: groups.size + 1, suite, name, status, expected, actual, inputKind, count: 0, examples: [] };
      groups.set(key, group);
    }
    group.count++;
    if (
      group.examples.length < 3 &&
      isField &&
      !sensitive.test(name) &&
      (value === null || ['boolean', 'number', 'string'].includes(typeof value))
    ) {
      const sample = JSON.stringify(value);
      if (sample.length <= 120 && !group.examples.includes(sample)) group.examples.push(sample);
    }
  }
  return redact([...groups.values()]);
}

export function formatRunReview(
  evidence: Evidence[],
  summary: { total: number; byStatus: Record<string, number> }[],
  review: Review,
  paging: { offset?: number; limit?: number },
) {
  const available = new Map(evidence.map((group) => [group.id, group]));
  function take(id: number) {
    const group = available.get(id);
    check(group, 'Each evidence ID must belong to this run and be used only once.');
    available.delete(id);
    return group;
  }

  const findings = review.findings.map(({ title, action, groupIds }) => {
    const groups = groupIds.map(take);
    const count = groups.reduce((sum, group) => sum + group.count, 0);
    return { title, action, groups, count };
  });
  review.excludedGroupIds?.forEach(take);
  check(!available.size, 'Read every evidence page and account for each group as reported or excluded.');

  const { items, total, nextOffset } = page(findings, paging);
  const t = (key: string) => i18n.t(key);
  const lines: string[] = [];
  if (!paging.offset) {
    const countStatus = (status: TestStatus) => summary.reduce((sum, suite) => sum + (suite.byStatus[status] ?? 0), 0);
    const counts = [
      [t('tests.resultsTitle'), summary.reduce((sum, suite) => sum + suite.total, 0)],
      [t('common.passed'), countStatus(TestStatus.Pass)],
      [t('common.failed'), countStatus(TestStatus.Fail) + countStatus(TestStatus.FailNoResponse)],
      [t('common.bugs'), countStatus(TestStatus.Bug)],
      [t('common.warnings'), countStatus(TestStatus.Warning)],
      [t('common.manual'), countStatus(TestStatus.Manual)],
      [t('common.info'), countStatus(TestStatus.Info)],
    ];
    lines.push(
      '## ' + t('tests.generateAndRun'),
      '',
      counts.map(([label, count]) => label + ': ' + count).join(' · '),
      '',
      '### ' + t('tests.securityTests'),
      '',
      tableCell(redact(review.securitySummary)),
      '',
      '### ' + t('tests.performanceInsights'),
      '',
      tableCell(redact(review.performanceSummary)),
      '',
      '### ' + t('comparison.potentialBugs') + ' (' + total + ')',
      '',
    );
    if (total) {
      const headers = [t('common.bug'), t('ai.evidence'), t('mcp.affectedChecks'), t('mcp.reviewAction')];
      lines.push('| ' + headers.join(' | ') + ' |', '| --- | --- | --- | --- |');
    } else lines.push(t('mcp.noActionableFindings'));
  }
  for (const { title, action, groups, count } of items) {
    const observations = groups.map((group) => {
      const field = group.examples.length ? group.name + ' = ' + group.examples[0] : group.name;
      return tableCell(group.suite + ' / ' + field + ' · ' + group.status + ' · ' + group.expected + ' → ' + group.actual);
    });
    const cells = [tableCell(redact(title)), [...new Set(observations)].join('<br>'), count, tableCell(redact(action))];
    lines.push('| ' + cells.join(' | ') + ' |');
  }
  return { total, nextOffset, displayMarkdown: lines.join('\n') };
}
