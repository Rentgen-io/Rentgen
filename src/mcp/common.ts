import { HttpRequest } from 'shared/types/http';
import { PostmanRequest } from 'shared/types/postman';
import { isFormDataBody } from 'shared/utils/http';
import { store } from 'src/store';
import { selectSelectedEnvironment } from 'src/store/selectors';
import { findFolderById, findRequestById } from 'src/utils/collection';
import { substituteRequestVariables } from 'src/utils/environment';
import { isHttpUrl } from 'src/utils/url';

export class CommandError extends Error {}

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new CommandError(message);
}

export function folder(id: string) {
  const item = findFolderById(store.getState().collection.data, id);
  check(item, 'Unknown folderId. Use rentgen_list_collection.');
  return item;
}

export function saved(id: string) {
  const item = findRequestById(store.getState().collection.data, id);
  check(item, 'Unknown requestId. Use rentgen_list_collection.');
  return item;
}

export function editor(): PostmanRequest {
  const { method, url, headers, body } = store.getState().request;
  return { method, url, header: headers, body };
}

export function environment(id?: string | null) {
  const state = store.getState();
  if (id === undefined) return selectSelectedEnvironment(state);
  if (id === null) return null;
  const env = state.environment.environments.find((entry) => entry.id === id);
  check(env, 'Unknown environmentId. Use rentgen_list_environments.');
  return env;
}

export function resolveRequest(request: PostmanRequest) {
  const state = store.getState();
  return {
    method: request.method,
    ...substituteRequestVariables(
      request.body ?? {},
      environment(),
      state.environment.dynamicVariables,
      request.header,
      state.settings.testEngine.configuration,
      request.url,
    ),
  };
}

// Never let tool input choose paths for the desktop multipart file reader.
export function validateHttp({ url, body }: HttpRequest) {
  check(isHttpUrl(url), 'An HTTP(S) URL is required. Check the environment variables.');
  check(!isFormDataBody(body) || !body.files?.length, 'Local file uploads require the desktop UI.');
}

export function page<T>(items: T[], { offset = 0, limit = 50 }: { offset?: number; limit?: number }) {
  const end = offset + limit;
  return { items: items.slice(offset, end), total: items.length, nextOffset: end < items.length ? end : null };
}

export function textPage(text: string, offset = 0) {
  const end = offset + 16000;
  return { content: text.slice(offset, end), nextOffset: end < text.length ? end : null, length: text.length };
}

const HIDDEN = '[REDACTED]';
export const sensitive =
  /authorization|cookie|password|passwd|secret|token|api[-_]?key|private[-_]?key|credential|signature|session[-_]?id/i;

// Scrub structured JSON, Postman key/value pairs, raw JSON strings and common URL/header credentials.
// Results can still contain business data. A bearer token must only be shared with a trusted agent.
export function redact<T>(data: T): T {
  const state = store.getState();
  const values = [
    ...state.environment.environments.flatMap((env) =>
      env.variables
        .filter((v) => !/^(?:base_?url|host|origin)$/i.test(v.key) || !isHttpUrl(v.value))
        .map((v) => v.value),
    ),
    ...state.environment.dynamicVariables.map((v) => v.currentValue),
    ...state.settings.ai.providers.map((p) => p.apiKey),
    state.settings.ai.license?.key,
  ].filter((v): v is string => !!v && v.length >= 4);
  const known = [...new Set(values)].sort((a, b) => b.length - a.length);
  function clean(value: unknown, depth: number, fieldName = ''): unknown {
    if (depth > 48) return HIDDEN;
    if (Array.isArray(value)) {
      if (value.length === 2 && typeof value[0] === 'string' && sensitive.test(value[0])) return [value[0], HIDDEN];
      return value.map((item) => clean(item, depth + 1));
    }
    if (value && typeof value === 'object') {
      const field = (value as { key?: unknown }).key;
      return Object.fromEntries(
        Object.entries(value).map(([key, v]) => [
          key,
          sensitive.test(key) ||
          key === 'src' ||
          (key === 'value' && typeof field === 'string' && sensitive.test(field))
            ? HIDDEN
            : clean(v, depth + 1, key),
        ]),
      );
    }
    if (typeof value !== 'string') return value;
    if (
      /^(?:id|requestId|parentId|runId|activeRunId|folderId|environmentId|selectedEnvironmentId)$/.test(fieldName) &&
      /^(?:default|(?:req|folder|hist|env|dvar)_\d+_[a-z0-9]+|[0-9a-f-]{36})$/.test(value)
    )
      return value;
    if (/^\s*(?:\{|\[)/.test(value)) {
      try {
        return JSON.stringify(clean(JSON.parse(value), depth + 1));
      } catch {
        /* plain text */
      }
    }
    let text = value
      .replace(/(https?:\/\/)[^/@\s]+@/gi, '$1' + HIDDEN + '@')
      .replace(/([?&][^=&\s]*(?:key|password|signature|token|secret|auth)[^=&\s]*=)[^&#\s]*/gi, '$1' + HIDDEN)
      .replace(/\b(Bearer|Basic)\s+[^\s,"]+/gi, '$1 ' + HIDDEN);
    for (const secret of known) text = text.replaceAll(secret, HIDDEN);
    return text;
  }
  return clean(data, 0) as T;
}
