import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CopyFormat, McpStatus } from 'shared/mcp';
import { MCP_CLIENTS, McpClientId } from 'shared/mcp-config';
import Button, { ButtonSize, ButtonType } from 'src/components/buttons/Button';
import Toggle from 'src/components/inputs/Toggle';
import SimpleSelect from 'src/components/inputs/SimpleSelect';
import { notify } from 'src/services/notify';
import SettingsHeader from '../SettingsHeader';

export default function McpSettings() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<McpStatus>();
  const [changing, setChanging] = useState(false);
  const [failed, setFailed] = useState(false);
  const [client, setClient] = useState<McpClientId>('json');
  const preset = MCP_CLIENTS.find(({ id }) => id === client)!;

  useEffect(() => {
    window.electronAPI
      .mcpSettings()
      .then(setStatus)
      .catch(() => setFailed(true));
  }, []);

  const change = async (enabled: boolean) => {
    setChanging(true);
    try {
      setStatus(await window.electronAPI.mcpSettings(enabled));
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setChanging(false);
    }
  };
  const copy = async (format: CopyFormat) => {
    const success = await window.electronAPI.copyMcpConfig(format).catch(() => false);
    if (success) notify.success(t('common.copied'));
    else notify.error(t('common.failedCopy'));
  };

  return (
    <section className="flex flex-col gap-3">
      <SettingsHeader>
        <span>MCP</span>
        <span className="font-normal text-xs text-muted-foreground" role="status">
          {status && (status.running ? t('common.enabled') : t('common.disabled'))}
        </span>
      </SettingsHeader>
      <Toggle
        className="text-xs justify-between"
        label={t('mcp.enable')}
        checked={!!status?.enabled}
        disabled={changing || !status}
        onChange={(e) => change(e.target.checked)}
      />
      <p className="m-0 text-xs text-muted-foreground">{t('mcp.description')}</p>
      {(failed || status?.error || (status?.enabled && !status.running)) && (
        <p role="alert" className="m-0 text-xs text-destructive">
          {t('mcp.error')} {status?.error} {status?.url}
        </p>
      )}
      {status?.running && (
        <>
          <code className="text-xs bg-surface px-3 py-2 rounded border border-border select-all">{status.url}</code>
          <p className="m-0 text-xs text-muted-foreground">{t('mcp.localClients')}</p>
          <label className="flex flex-wrap gap-2 items-center text-xs">
            <span>{t('mcp.agent')}</span>
            <SimpleSelect
              value={client}
              options={MCP_CLIENTS.map(({ id, label }) => ({ value: id, label }))}
              onChange={(event) => setClient(event.target.value as McpClientId)}
            />
          </label>
          {preset.file && <code className="text-xs select-all">{preset.file}</code>}
          <p className="m-0 text-xs text-muted-foreground">
            {t(
              client === 'json' ? 'mcp.httpSetup' : client === 'claude-desktop' ? 'mcp.desktopSetup' : 'mcp.fileSetup',
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button buttonSize={ButtonSize.SMALL} onClick={() => copy(client)}>
              {t('common.copy')} {client === 'codex' ? 'TOML' : 'JSON'}
            </Button>
            <Button
              buttonSize={ButtonSize.SMALL}
              buttonType={ButtonType.SECONDARY_OUTLINE}
              onClick={() => copy('token')}
            >
              {t('common.copy')} {t('mcp.token')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
