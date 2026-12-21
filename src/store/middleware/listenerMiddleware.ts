import { createListenerMiddleware, isAnyOf, isFulfilled } from '@reduxjs/toolkit';
import { PostmanFolder } from 'shared/types/postman';
import { collectRequests } from 'shared/utils/collection';
import {
  saveCollection,
  saveDynamicVariables,
  saveEnvironments,
  saveHistory,
  saveMappings,
  saveSettings,
} from 'src/api/storage';
import type { AppDispatch, RootState } from 'src/store';
import { collectionRunActions } from 'src/store/slices/collectionRunSlice';
import { collectionActions, loadCollection } from 'src/store/slices/collectionSlice';
import { environmentActions, loadDynamicVariables, loadEnvironments } from 'src/store/slices/environmentSlice';
import { historyActions, loadHistory } from 'src/store/slices/historySlice';
import { loadMappings, mappingsActions } from 'src/store/slices/mappingsSlice';
import { preEvaluationActions } from 'src/store/slices/preEvaluationSlice';
import { requestActions } from 'src/store/slices/requestSlice';
import { responseActions } from 'src/store/slices/responseSlice';
import { loadSettings, settingsActions } from 'src/store/slices/settingsSlice';
import { extractDynamicVariables } from 'src/utils/dynamicVariable';

const isParametersUpdate = isAnyOf(requestActions.updateBodyParameters, requestActions.updateQueryParameters);

export const listenerMiddleware = createListenerMiddleware();
const startAppListening = listenerMiddleware.startListening.withTypes<RootState, AppDispatch>();

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

// Data that was just loaded from disk must not be written straight back
const isHydration = isFulfilled(
  loadCollection,
  loadDynamicVariables,
  loadEnvironments,
  loadHistory,
  loadMappings,
  loadSettings,
);

const writes = new Map<unknown, Promise<boolean>>();

// A command waits for the writes it triggered, including failures that settled before it returned.
// An old failure on an unrelated branch must not mark a subsequent send as failed.
export function trackPersistence() {
  const before = new Map(writes);
  return async () => {
    const changed = [...writes].filter(([key, value]) => before.get(key) !== value);
    return (await Promise.all(changed.map(([, value]) => value))).every(Boolean);
  };
}

/**
 * Saves a state branch whenever its reference changes.
 *
 * Immer only replaces references along the path that was actually modified, so this reacts to every
 * real mutation regardless of which action caused it, while UI-only actions (selection, editing flags, …)
 * leave the branch untouched and are ignored automatically — no action-type lists to maintain.
 *
 * The write is deferred by a single microtask, i.e. it runs right after the current (possibly nested)
 * dispatch chain finishes, so changes made by one dispatch (e.g. addEntry + enforceRetention, or removing
 * all mappings of a folder) are coalesced into a single write of the final state.
 */
const persist = <T>(select: (state: RootState) => T, save: (value: T) => void | Promise<{ success: boolean }>) =>
  startAppListening({
    predicate: (action, currentState, originalState) =>
      !isHydration(action) && select(currentState) !== select(originalState),
    effect: (_, { getState }) => {
      const write = Promise.resolve()
        .then(async () => {
          if (writes.get(save) !== write) return true;
          const result = await save(select(getState()));
          return result ? result.success : true;
        })
        .catch(() => false);
      writes.set(save, write);
    },
  });

persist((state) => state.collection.data, saveCollection);
persist((state) => state.environment.environments, saveEnvironments);
persist((state) => state.environment.dynamicVariables, saveDynamicVariables);
persist((state) => state.history.entries, saveHistory);
persist((state) => state.mappings, saveMappings);
persist((state) => state.settings, saveSettings);

// ---------------------------------------------------------------------------
// Side effects
// ---------------------------------------------------------------------------

// Clean up data linked to requests that disappeared from the collection, whatever removed them
// (removeRequest, removeFolder, import in replace mode, …): their mappings and dynamic variables
startAppListening({
  predicate: (action, currentState, originalState) =>
    !isHydration(action) && currentState.collection.data !== originalState.collection.data,
  effect: (_, { dispatch, getOriginalState, getState }) => {
    const requestIds = (folders: PostmanFolder[]) => collectRequests(folders).map(({ id }) => id);

    const { collection, environment } = getState();
    const remainingIds = new Set(requestIds(collection.data.item));
    const removedIds = new Set(
      requestIds(getOriginalState().collection.data.item).filter((id) => !remainingIds.has(id)),
    );

    if (removedIds.size === 0) return;

    removedIds.forEach((id) => dispatch(mappingsActions.removeMappings(id)));

    const keptVariables = environment.dynamicVariables.filter(({ requestId }) => !removedIds.has(requestId));
    if (keptVariables.length !== environment.dynamicVariables.length)
      dispatch(environmentActions.setDynamicVariables(keptVariables));
  },
});

// Keep history within the configured size / retention limits
startAppListening({
  matcher: isAnyOf(
    historyActions.addEntry,
    historyActions.setEntries,
    settingsActions.setHistoryRetention,
    settingsActions.setHistorySize,
  ),
  effect: (_, { dispatch, getState }) => {
    const { size, retention } = getState().settings.general.history;
    dispatch(historyActions.enforceRetention({ maxSize: size, retention }));
  },
});

// Update dynamic variables extracted from the received response
startAppListening({
  actionCreator: responseActions.setResponse,
  effect: ({ payload: response }, { dispatch, getState }) => {
    const { collection, environment } = getState();
    if (!collection.selectedRequestId) return;

    extractDynamicVariables(environment.dynamicVariables, collection.selectedRequestId, response, (variable, value) =>
      dispatch(environmentActions.updateDynamicVariableValue({ id: variable.id, value })),
    );
  },
});

// Store body / query parameters as mappings and reflect them in the request's run result
startAppListening({
  matcher: isParametersUpdate,
  effect: (action, { dispatch, getState }) => {
    const parameters = action.payload;
    const requestId = getState().collection.selectedRequestId;

    if (!requestId || Object.keys(parameters).length === 0) return;

    const isBodyParameters = requestActions.updateBodyParameters.match(action);
    const setMappings = isBodyParameters ? mappingsActions.setBodyMappings : mappingsActions.setQueryMappings;

    dispatch(setMappings({ requestId, mappings: parameters }));

    const result = getState().collectionRun.results[requestId];
    if (result)
      dispatch(
        collectionRunActions.addResult({
          ...result,
          [isBodyParameters ? 'bodyParameters' : 'queryParameters']: parameters,
        }),
      );
  },
});

// Write pre-evaluation edits into the selected request of the collection (which then gets persisted)
startAppListening({
  matcher: isAnyOf(
    preEvaluationActions.addPreEvaluationQuestion,
    preEvaluationActions.removePreEvaluationQuestion,
    preEvaluationActions.setPreEvaluationQuestions,
    preEvaluationActions.updatePreEvaluation,
    preEvaluationActions.updatePreEvaluationQuestion,
  ),
  effect: (_, { dispatch, getState }) => {
    const { collection, preEvaluation } = getState();

    if (preEvaluation.data && collection.selectedRequestId)
      dispatch(
        collectionActions.updatePreEvaluation({
          preEvaluation: preEvaluation.data,
          requestId: collection.selectedRequestId,
        }),
      );
  },
});

export default listenerMiddleware;
