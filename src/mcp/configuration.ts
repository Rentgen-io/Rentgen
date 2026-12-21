import type { Input } from 'shared/mcp';
import { isSuccessStatus } from 'shared/responseStatus';
import { generateEnvironmentId } from 'shared/utils/id';
import { store } from 'src/store';
import { collectionActions } from 'src/store/slices/collectionSlice';
import { collectionRunActions } from 'src/store/slices/collectionRunSlice';
import { environmentActions as actions } from 'src/store/slices/environmentSlice';
import { mappingsActions } from 'src/store/slices/mappingsSlice';
import { preEvaluationActions } from 'src/store/slices/preEvaluationSlice';
import { requestActions } from 'src/store/slices/requestSlice';
import { getInitialParameterValue } from 'src/test-engine/parameters';
import { parseJsonObject } from 'src/utils/object';
import { findPromptPointers, getPreEvaluationError, parseCsv } from 'src/utils/pre-evaluation';
import { check, environment, saved } from './common';
import { getMappingReview, mappingContext, markMappingsReviewed } from './mappingReview';
import { extractStatusCode } from 'src/utils/http';

const { getState, dispatch } = store;

export function listEnvironments() {
  const { environments, selectedEnvironmentId, dynamicVariables } = getState().environment;
  return {
    selectedEnvironmentId,
    environments: environments.map(({ id, title, variables }) => ({
      id,
      title,
      keys: variables.map(({ key }) => key),
    })),
    dynamicVariables: dynamicVariables.map(({ id, requestId, environmentId, key, source, selector, lastUpdated }) => ({
      id,
      requestId,
      environmentId,
      key,
      source,
      selector,
      lastUpdated,
    })),
  };
}

export function saveEnvironment({ environmentId, title, variables = [] }: Input<'save_environment'>) {
  const previous = environmentId ? environment(environmentId) : null;
  const id = previous?.id ?? generateEnvironmentId();
  check(
    !(getState().environment.isEditing && getState().environment.editingEnvironmentId === id),
    'Close the environment editor first.',
  );
  const fields = new Map(previous?.variables.map((v) => [v.key, v]));
  variables.forEach((v) => fields.set(v.key, v));
  const next = { id, title, variables: [...fields.values()], color: previous?.color ?? '#f97316' };
  if (previous) dispatch(actions.updateEnvironment(next));
  else dispatch(actions.setEnvironments([...getState().environment.environments, next]));
  return { environmentId: id };
}

export function setDynamicVariable(args: Input<'set_dynamic_variable'>) {
  saved(args.requestId);
  environment(args.environmentId);
  const existing = getState().environment.dynamicVariables.find(
    (v) => v.key === args.key && v.environmentId === args.environmentId,
  );
  const variable = { ...args, currentValue: null };
  if (existing) dispatch(actions.overwriteDynamicVariables({ ids: [existing.id], variable }));
  else dispatch(actions.addDynamicVariable(variable));
  return { key: args.key, requestId: args.requestId };
}

export function applyTestMappings(
  target: string | null | undefined,
  fields: Input<'set_mappings'>['fields'],
  requireAll = false,
) {
  const state = getState();
  const context = mappingContext(target);
  const { requestId } = context;
  check(
    isSuccessStatus(extractStatusCode(context.response ?? null)),
    'Send this request successfully before mapping fields.',
  );
  const body = { ...context.body };
  const query = { ...context.query };
  const keys = new Set(fields.map((f) => JSON.stringify([f.location, f.path])));
  check(keys.size === fields.length, 'Submit each field once.');
  if (requireAll)
    check(
      fields.length === Object.keys(body).length + Object.keys(query).length,
      'Review every body/query field from mappingReview.fields and include all of them in fields.',
    );
  const config = state.settings.testEngine.configuration;
  for (const { location, path, type, mandatory, value, overrides } of fields) {
    const targetMappings = location === 'body' ? body : query;
    check(
      Object.hasOwn(targetMappings, path) && !Object.hasOwn(Object.prototype, path),
      'Unknown field. Inspect get_request first.',
    );
    const previous = targetMappings[path];
    const next = type === previous.type ? { ...previous } : getInitialParameterValue(type, config);
    next.mandatory = mandatory ?? previous.mandatory ?? true;
    if (value !== undefined) {
      if (typeof value === 'string') check(type === 'enum', 'Text value requires type enum.');
      else {
        check(['string', 'number', 'numeric_string'].includes(type) && value.min <= value.max, 'Invalid range.');
        if (type === 'string')
          check(
            Number.isInteger(value.min) && Number.isInteger(value.max) && value.min >= 0 && value.max <= 100000,
            'Invalid string lengths.',
          );
      }
      next.value = value;
    }
    if (type === 'enum')
      check(
        typeof next.value === 'string' && next.value.split(',').every((v) => v.trim()),
        'Provide a known-good enum value for ' + path + '. One example is sufficient.',
      );
    if (overrides) next.overrides = overrides;
    targetMappings[path] = next;
  }
  if (requestId) {
    dispatch(mappingsActions.setBodyMappings({ requestId, mappings: body }));
    dispatch(mappingsActions.setQueryMappings({ requestId, mappings: query }));
    const result = state.collectionRun.results[requestId];
    if (result) dispatch(collectionRunActions.addResult({ ...result, bodyParameters: body, queryParameters: query }));
  }
  if (target === undefined || target === null || state.collection.selectedRequestId === requestId) {
    dispatch(requestActions.setBodyParameters(body));
    dispatch(requestActions.setQueryParameters(query));
  }
  markMappingsReviewed(target, fields);
  return { requestId, updated: fields.length, mappingReview: getMappingReview(target) };
}

export function setMappings({ requestId, fields }: Input<'set_mappings'>) {
  saved(requestId);
  return applyTestMappings(requestId, fields);
}

export function configureEvaluation({
  requestId,
  questions,
  csv,
  iterations,
  promptPath,
  responsePath,
}: Input<'configure_pre_evaluation'>) {
  const { request } = saved(requestId);
  check(!!questions !== !!csv, 'Supply either questions or csv.');
  const preEvaluation = {
    iterations,
    promptPath,
    responsePath,
    questions: csv
      ? parseCsv(csv)
      : (questions ?? []).map((q) => ({
          id: crypto.randomUUID(),
          prompt: q.prompt,
          contains: q.contains ?? [],
          notContains: q.notContains ?? [],
          containsMode: q.containsMode ?? ('OR' as const),
          notContainsMode: q.notContainsMode ?? ('OR' as const),
        })),
  };
  const error = getPreEvaluationError(
    { ...request, body: request.body ?? {} },
    preEvaluation,
    findPromptPointers(parseJsonObject(request.body?.raw ?? '')),
  );
  check(!error, error?.key ?? 'Invalid evaluation.');
  dispatch(collectionActions.updatePreEvaluation({ requestId, preEvaluation }));
  if (getState().collection.selectedRequestId === requestId)
    dispatch(preEvaluationActions.setPreEvaluation(preEvaluation));
  return { requestId, planned: iterations * preEvaluation.questions.length };
}
