import { HttpResponse } from 'shared/types/http';
import { PostmanRequest } from 'shared/types/postman';
import { RequestParameters } from 'shared/types/testing';
import { store } from 'src/store';
import { getBodyParameterValue } from 'src/test-engine/parameters';
import { buildRequestBody, extractStatusCode } from 'src/utils/http';
import { isSuccessStatus } from 'shared/responseStatus';
import { extractQueryParameters } from 'src/utils/url';
import { editor, redact, saved, sensitive } from './common';

// A review belongs to one request definition, environment and set of mappings, including UI edits.
// This is ephemeral agent workflow state, independent of the UI's ability to run tests.
const reviewed = new Map<string, string>();

export function mappingContext(requestId?: string | null) {
  const state = store.getState();
  const useEditor = requestId === undefined || requestId === null;
  const id = useEditor ? state.collection.selectedRequestId : requestId;
  const result = id ? state.collectionRun.results[id] : undefined;
  return {
    requestId: id,
    request: useEditor ? editor() : saved(requestId).request,
    body:
      (useEditor ? state.request.bodyParameters : result?.bodyParameters) ??
      (id ? state.mappings[id]?.body : undefined) ??
      {},
    query:
      (useEditor ? state.request.queryParameters : result?.queryParameters) ??
      (id ? state.mappings[id]?.query : undefined) ??
      {},
    response: useEditor ? state.response.httpResponse : result?.response,
  };
}

function signature(
  requestId: string | null | undefined,
  request: PostmanRequest,
  body: RequestParameters,
  query: RequestParameters,
) {
  return JSON.stringify([
    requestId,
    request.method,
    request.url,
    request.header,
    request.body ?? {},
    store.getState().environment.selectedEnvironmentId,
    body,
    query,
  ]);
}

function singleEnumExample(sample: unknown) {
  if (typeof sample !== 'string' || !sample || sample !== sample.trim()) return undefined;
  // Enum settings use commas as separators. Only suggest a literal, unmasked choice.
  if (sample.includes(',') || sample.includes('{{') || sample.includes('[REDACTED]')) return undefined;
  return redact(sample) === sample ? sample : undefined;
}

export function getMappingReview(requestId?: string | null) {
  const context = mappingContext(requestId);
  const { request, body, query, response } = context;
  const id = context.requestId ?? 'editor';
  const payload = buildRequestBody(request.body ?? {});
  const queryValues = extractQueryParameters((response && baselineUrls.get(response)) ?? request.url);
  const baselineSucceeded = isSuccessStatus(extractStatusCode(response ?? null));
  const fields = (['body', 'query'] as const).flatMap((location) =>
    Object.entries(location === 'body' ? body : query).map(([path, current]) => {
      const sample = sensitive.test(path)
        ? '[REDACTED]'
        : location === 'body'
          ? getBodyParameterValue(payload, path)
          : queryValues[path];
      const { type, mandatory, value, overrides } = current;
      // Only ranges and enum examples are editable values in the MCP field schema.
      let setting = ['string', 'number', 'numeric_string', 'enum'].includes(type) ? value : undefined;
      if (type === 'enum' && !setting && baselineSucceeded) setting = singleEnumExample(sample);
      return {
        location,
        path,
        current,
        sample,
        suggested: {
          location,
          path,
          type,
          mandatory,
          ...(setting !== undefined ? { value: setting } : {}),
          ...(overrides ? { overrides } : {}),
        },
      };
    }),
  );
  const reviewRequired = fields.length > 0 && reviewed.get(id) !== signature(context.requestId, request, body, query);
  return {
    state: !baselineSucceeded ? 'baseline_required' : reviewRequired ? 'mapping_review_required' : 'ready',
    nextTool: !baselineSucceeded ? 'rentgen_send_request' : 'rentgen_run_tests',
    fields,
    scopeNotes: fields.flatMap((field) =>
      field.current.type === 'enum' &&
      typeof field.current.value === 'string' &&
      field.current.value.split(',').filter((v) => v.trim()).length === 1
        ? [field.path + ' uses one configured enum example.']
        : [],
    ),
    guidance:
      'Review each field using its role, sample and the endpoint context. Use string for free text, email for an email address and enum for a predefined choice. For a new enum, set value to the known-good sample. Do not search for other choices. Submit all reviewed definitions through run_tests.fields or set_mappings.',
  };
}

export function markMappingsReviewed(
  target: string | null | undefined,
  fields: { location: 'body' | 'query'; path: string }[],
) {
  const { requestId, request, body, query } = mappingContext(target);
  const provided = new Set(fields.map((f) => JSON.stringify([f.location, f.path])));
  const complete =
    Object.keys(body).every((path) => provided.has(JSON.stringify(['body', path]))) &&
    Object.keys(query).every((path) => provided.has(JSON.stringify(['query', path])));
  if (complete) {
    reviewed.set(requestId ?? 'editor', signature(requestId, request, body, query));
    if (reviewed.size > 200) reviewed.delete(reviewed.keys().next().value!);
  }
  return complete;
}

// Responses received through a different environment cannot establish a test baseline for the selected one.
export const baselineEnvironments = new WeakMap<HttpResponse, string | null>();

// The URL actually sent may come entirely from the selected environment.
export const baselineUrls = new WeakMap<HttpResponse, string>();
