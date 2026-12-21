import { contextBridge, ipcRenderer } from 'electron';
import type { Command, CopyFormat, McpStatus, Reply } from 'shared/mcp';
import type { CliActionResult, CliStatus } from 'shared/types/cli';
import type { HttpRequest, HttpResponse } from 'shared/types/http';
import type { ExportResult, ImportResult } from 'shared/types/ipc';
import type { MappingsState } from 'shared/types/mappings';
import type { PostmanCollection } from 'shared/types/postman';
import type { ProjectExportResult, ProjectImportResult } from 'shared/types/project';
import type { SettingsState } from 'shared/types/settings';
import type { TestResults } from 'shared/types/testing';

interface ElectronApi {
  mcpSettings: (enabled?: boolean) => Promise<McpStatus>;
  copyMcpConfig: (format: CopyFormat) => Promise<boolean>;
  onMcpCall: (run: (id: string, command: Command) => Promise<Reply>, cancel: (id: string | null) => void) => () => void;
  abortHttp: (requestId: string) => void;
  connectWss: (payload: any) => void;
  disconnectWss: () => void;
  exportFile: (payload: {
    defaultPath?: string;
    content: string;
    filters?: Electron.FileFilter[];
  }) => Promise<{ canceled: boolean; filePath?: string; error?: string }>;
  exportPostmanCollection: (collection: PostmanCollection) => Promise<ExportResult>;
  exportProject: () => Promise<ProjectExportResult>;
  generateCertificate: (results: TestResults) => Promise<ExportResult>;
  getAppVersion: () => Promise<string>;
  getCliStatus: () => Promise<CliStatus>;
  importPostmanCollection: () => Promise<ImportResult>;
  importProject: () => Promise<ProjectImportResult>;
  installCli: () => Promise<CliActionResult>;
  loadCollection: () => Promise<any>;
  loadEnvironments: () => Promise<any>;
  loadDynamicVariables: () => Promise<any>;
  loadHistory: () => Promise<any>;
  loadMappings: () => Promise<MappingsState>;
  loadSettings: () => Promise<SettingsState>;
  onWssEvent: (callback: (data: any) => void) => () => void;
  openExternal: (url: string) => void;
  pingHost: (host: string) => Promise<any>;
  prepareTestFiles: () => Promise<string>;
  saveCollection: (collection: any) => Promise<{ success: boolean; error?: string }>;
  saveEnvironments: (environments: any) => Promise<{ success: boolean; error?: string }>;
  saveDynamicVariables: (variables: any) => Promise<{ success: boolean; error?: string }>;
  saveHistory: (entries: any) => Promise<{ success: boolean; error?: string }>;
  saveMappings: (mappings: MappingsState) => Promise<{ success: boolean }>;
  saveSettings: (settings: SettingsState) => void;
  selectFiles: () => Promise<string[]>;
  sendHttp: (request: HttpRequest, requestId?: string) => Promise<HttpResponse>;
  sendWss: (message: string) => void;
  uninstallCli: () => Promise<CliActionResult>;
}

contextBridge.exposeInMainWorld('electronAPI', {
  mcpSettings: (enabled) => ipcRenderer.invoke('mcp-settings', enabled),
  copyMcpConfig: (format) => ipcRenderer.invoke('mcp-copy', format),
  onMcpCall: (run, cancel) => {
    const handler = async (_: Electron.IpcRendererEvent, id: string, command: Command) => {
      try {
        ipcRenderer.send('mcp-reply', id, await run(id, command));
      } catch {
        ipcRenderer.send('mcp-reply', id, { error: 'Rentgen command failed.' });
      }
    };
    const stop = (_: Electron.IpcRendererEvent, id: string | null) => cancel(id);
    ipcRenderer.on('mcp-call', handler);
    ipcRenderer.on('mcp-cancel', stop);
    ipcRenderer.send('mcp-ready');
    return () => {
      ipcRenderer.off('mcp-call', handler);
      ipcRenderer.off('mcp-cancel', stop);
    };
  },
  abortHttp: (requestId: string): void => ipcRenderer.send('http-abort', requestId),
  connectWss: (payload: any): void => ipcRenderer.send('wss-connect', payload),
  disconnectWss: (): void => ipcRenderer.send('wss-disconnect'),
  exportFile: (payload: { defaultPath?: string; content: string; filters?: Electron.FileFilter[] }) =>
    ipcRenderer.invoke('export-file', payload),
  exportPostmanCollection: (collection: PostmanCollection): Promise<ExportResult> =>
    ipcRenderer.invoke('export-postman-collection', collection),
  exportProject: (): Promise<ProjectExportResult> => ipcRenderer.invoke('export-project'),
  generateCertificate: (results: TestResults): Promise<ExportResult> =>
    ipcRenderer.invoke('generate-certificate', results),
  getAppVersion: (): Promise<string> => ipcRenderer.invoke('get-app-version'),
  getCliStatus: (): Promise<CliStatus> => ipcRenderer.invoke('cli-status'),
  importPostmanCollection: (): Promise<ImportResult> => ipcRenderer.invoke('import-postman-collection'),
  importProject: (): Promise<ProjectImportResult> => ipcRenderer.invoke('import-project'),
  installCli: (): Promise<CliActionResult> => ipcRenderer.invoke('cli-install'),
  loadCollection: (): Promise<any> => ipcRenderer.invoke('load-collection'),
  loadEnvironments: (): Promise<any> => ipcRenderer.invoke('load-environments'),
  loadDynamicVariables: (): Promise<any> => ipcRenderer.invoke('load-dynamic-variables'),
  loadHistory: (): Promise<any> => ipcRenderer.invoke('load-history'),
  loadMappings: (): Promise<MappingsState> => ipcRenderer.invoke('load-mappings'),
  loadSettings: (): Promise<SettingsState> => ipcRenderer.invoke('load-settings'),
  onWssEvent: (callback): (() => void) => {
    const handler = (_: Electron.IpcRendererEvent, data: any) => callback(data);
    ipcRenderer.on('wss-event', handler);
    return () => {
      ipcRenderer.off('wss-event', handler);
    };
  },
  openExternal: (url: string) => ipcRenderer.send('open-external', url),
  pingHost: (host: string): Promise<any> => ipcRenderer.invoke('ping-host', host),
  prepareTestFiles: (): Promise<string> => ipcRenderer.invoke('prepare-test-files'),
  saveCollection: (collection: any): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('save-collection', collection),
  saveEnvironments: (environments: any): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('save-environments', environments),
  saveDynamicVariables: (variables: any): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('save-dynamic-variables', variables),
  saveHistory: (entries: any): Promise<{ success: boolean; error?: string }> =>
    ipcRenderer.invoke('save-history', entries),
  saveMappings: (mappings: MappingsState) => ipcRenderer.invoke('save-mappings', mappings),
  saveSettings: (settings: SettingsState): void => ipcRenderer.send('save-settings', settings),
  selectFiles: (): Promise<string[]> => ipcRenderer.invoke('select-files'),
  sendHttp: (request: HttpRequest, requestId?: string): Promise<HttpResponse> =>
    ipcRenderer.invoke('http-request', request, requestId),
  sendWss: (message: string): void => ipcRenderer.send('wss-send', message),
  uninstallCli: (): Promise<CliActionResult> => ipcRenderer.invoke('cli-uninstall'),
} as ElectronApi);

declare global {
  interface Window {
    electronAPI: ElectronApi;
  }
}
