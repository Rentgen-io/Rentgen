import { cancelFolderRun, cancelRequestRun, runFolder, runRequest } from 'src/services/collectionRunner';

export function useCollectionRunner() {
  return { cancelFolderRun, cancelRequestRun, runFolder, runRequest };
}
