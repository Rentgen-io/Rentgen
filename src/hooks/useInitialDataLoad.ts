import { useEffect } from 'react';
import { cancelCall, handleCommand } from 'src/mcp/commands';
import { useAppDispatch } from 'src/store/hooks';
import { loadCollection } from 'src/store/slices/collectionSlice';
import { loadDynamicVariables, loadEnvironments } from 'src/store/slices/environmentSlice';
import { loadHistory } from 'src/store/slices/historySlice';
import { loadMappings } from 'src/store/slices/mappingsSlice';
import { loadSettings } from 'src/store/slices/settingsSlice';

export function useInitialDataLoad() {
  const dispatch = useAppDispatch();

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    Promise.all([
      dispatch(loadCollection()).unwrap(),
      dispatch(loadEnvironments()).unwrap(),
      dispatch(loadDynamicVariables()).unwrap(),
      dispatch(loadSettings()).unwrap(),
      dispatch(loadMappings()).unwrap(),
      dispatch(loadHistory()).unwrap(),
    ])
      .then(() => {
        if (!disposed) unsubscribe = window.electronAPI.onMcpCall(handleCommand, cancelCall);
      })
      .catch(() => console.error('MCP unavailable because startup data failed to load.'));
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [dispatch]);
}
