import type { RootState } from 'src/store';
import { selectSelectedEnvironment } from 'src/store/selectors';
import { substituteRequestVariables } from 'src/utils/environment';

export function getEditorTestOptions(state: RootState) {
  const { body, headers, method, url, bodyParameters, queryParameters } = state.request;
  return {
    ...substituteRequestVariables(
      body,
      selectSelectedEnvironment(state),
      state.environment.dynamicVariables,
      headers,
      state.settings.testEngine.configuration,
      url,
    ),
    bodyParameters,
    method,
    queryParameters,
  };
}
