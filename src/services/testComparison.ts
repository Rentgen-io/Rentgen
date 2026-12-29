import type { HttpResponse, ResponseBody } from 'shared/types/http';
import type { TestResult, TestResults } from 'shared/types/testing';
import { detectObjectType, truncateValue } from 'src/utils/object';

export interface PotentialBug {
  name: string;
  issue: string;
  originalResponse: HttpResponse | null;
  modifiedResponse: HttpResponse | null;
}

export function findComparisonIssues(items: TestResults[]): PotentialBug[] {
  if (items.length < 2) return [];
  const collectPotentialBugs = (
    originalTests: TestResult[],
    modifiedTests: TestResult[],
    matchByValue?: boolean,
  ): PotentialBug[] =>
    originalTests.flatMap((originalTest, index) => {
      const modifiedTest =
        modifiedTests.find(
          (test) => test.name === originalTest.name && (!matchByValue || test.value === originalTest.value),
        ) || (matchByValue ? modifiedTests[index] : null);
      const originalResponse = originalTest?.response;
      const modifiedResponse = modifiedTest?.response ?? null;
      const issues = compareHttpResponses(originalResponse, modifiedResponse);

      if (issues.length === 0) return [];

      return [
        {
          name: `⚠️ ${originalTest.name}` + (matchByValue ? ` (value: ${truncateValue(originalTest.value)})` : ''),
          issue: transformIssues(issues),
          originalResponse,
          modifiedResponse,
        },
      ];
    });

  return [
    ...collectPotentialBugs(items[0].securityTests, items[1].securityTests),
    ...collectPotentialBugs(items[0].performanceTests, items[1].performanceTests),
    ...collectPotentialBugs(items[0].dataDrivenTests, items[1].dataDrivenTests, true),
  ];
}

function compareHttpResponses(originalResponse: HttpResponse | null, modifiedResponse: HttpResponse | null): string[] {
  const issues: string[] = [];

  if (originalResponse === null && modifiedResponse === null) return issues;
  if (originalResponse !== null && modifiedResponse === null) return ['Entire response disappeared'];
  if (originalResponse === null && modifiedResponse !== null) return ['Entire response appeared'];

  if (originalResponse!.status !== modifiedResponse!.status)
    issues.push(`Status changed: '${originalResponse!.status}' → '${modifiedResponse!.status}'`);

  issues.push(...compareHttpResponseBodies(originalResponse!.body, modifiedResponse!.body));

  return issues;
}

function compareHttpResponseBodies(
  originalValue: ResponseBody,
  modifiedValue: ResponseBody,
  path: string = 'body',
): string[] {
  const issues: string[] = [];

  const hasOwnKey = (record: Record<string, unknown>, key: string): boolean =>
    Object.prototype.hasOwnProperty.call(record, key);

  const compare = (
    previous: unknown,
    current: unknown,
    currentPath: string,
    previousExists: boolean,
    currentExists: boolean,
  ): void => {
    if (previousExists && !currentExists) {
      issues.push(`'${currentPath}' disappeared`);
      return;
    }

    if (!previousExists && currentExists) {
      issues.push(`'${currentPath}' appeared`);
      return;
    }

    if (!previousExists && !currentExists) return;

    const previousType = detectObjectType(previous);
    const currentType = detectObjectType(current);

    if (previousType !== currentType) {
      issues.push(`Type changed at '${currentPath}': '${previousType}' → '${currentType}'`);
      return;
    }

    if (previousType === 'object') {
      const previousObject =
        previous !== null && typeof previous === 'object' && !Array.isArray(previous)
          ? (previous as Record<string, unknown>)
          : {};
      const currentObject =
        current !== null && typeof current === 'object' && !Array.isArray(current)
          ? (current as Record<string, unknown>)
          : {};
      const allKeys = new Set([...Object.keys(previousObject), ...Object.keys(currentObject)]);

      for (const key of allKeys) {
        compare(
          previousObject[key],
          currentObject[key],
          `${currentPath}.${key}`,
          hasOwnKey(previousObject, key),
          hasOwnKey(currentObject, key),
        );
      }

      return;
    }

    if (previousType === 'array') {
      const previousArray = Array.isArray(previous) ? previous : [];
      const currentArray = Array.isArray(current) ? current : [];
      const maxLength = Math.max(previousArray.length, currentArray.length);

      for (let index = 0; index < maxLength; index++) {
        compare(
          previousArray[index],
          currentArray[index],
          `${currentPath}[${index}]`,
          index < previousArray.length,
          index < currentArray.length,
        );
      }

      return;
    }
  };

  compare(originalValue, modifiedValue, path, originalValue !== undefined, modifiedValue !== undefined);

  return issues;
}

function transformIssues(issues: string[]): string {
  const appeared: string[] = [];
  const disappeared: string[] = [];
  const otherLines: string[] = [];

  for (const issue of issues) {
    const match = issue.trim().match(/^'([^']+)'\s+(appeared|disappeared)$/);

    if (match) {
      const [, field, status] = match;

      if (status === 'appeared') appeared.push(`'${field}'`);
      else disappeared.push(`'${field}'`);
    } else otherLines.push(issue);
  }

  const summary: string[] = [];
  if (appeared.length) summary.push(`Appeared: ${appeared.join(', ')}.`);
  if (disappeared.length) summary.push(`Disappeared: ${disappeared.join(', ')}.`);

  return [...otherLines, ...summary].join('\n');
}
