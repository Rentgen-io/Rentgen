import cn from 'classnames';
import { useTranslation } from 'react-i18next';
import { HistoryRetention } from 'shared/types/settings';
import { exportProject, importProject } from 'src/api/files';
import Button, { ButtonType } from 'src/components/buttons/Button';
import Input from 'src/components/inputs/Input';
import SimpleSelect from 'src/components/inputs/SimpleSelect';
import Toggle from 'src/components/inputs/Toggle';
import { notify } from 'src/services/notify';
import { useAppDispatch, useAppSelector } from 'src/store/hooks';
import { selectHistoryEnabled, selectHistoryRetention, selectHistorySize } from 'src/store/selectors';
import { modalsActions } from 'src/store/slices/modalsSlice';
import { settingsActions } from 'src/store/slices/settingsSlice';
import SettingsHeader from '../SettingsHeader';
import McpSettings from './McpSettings';

export function GeneralSettings() {
  const dispatch = useAppDispatch();
  const { t } = useTranslation();

  const historyEnabled = useAppSelector(selectHistoryEnabled);
  const historySize = useAppSelector(selectHistorySize);
  const historyRetention = useAppSelector(selectHistoryRetention);

  const retentionOptions = [
    { value: '1w', label: t('settings.history.week1') },
    { value: '1m', label: t('settings.history.month1') },
    { value: '3m', label: t('settings.history.months3') },
    { value: '6m', label: t('settings.history.months6') },
    { value: '1y', label: t('settings.history.year1') },
    { value: 'none', label: t('settings.history.noRetention') },
  ];

  const handleExportProject = async () => {
    const result = await exportProject();
    if (result.success) notify.success(t('common.exported'), { toastId: 'success-export-project' });
  };

  const handleImportProject = async () => {
    const result = await importProject();
    if (result.error) {
      notify.error(result.error);
      return;
    }

    if (result.success && result.data && result.meta && result.integrityStatus) {
      dispatch(modalsActions.closeSettingsModal());
      dispatch(
        modalsActions.openProjectImportConfirmModal({
          data: result.data,
          meta: result.meta,
          integrityStatus: result.integrityStatus,
          fileName: result.fileName ?? 'unknown',
        }),
      );
    }
  };

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <SettingsHeader>
          <span>{t('settings.history.title')}</span>
          <span className="font-normal text-xs text-muted-foreground">
            {historyEnabled ? t('common.enabled') : t('common.disabled')}
          </span>
        </SettingsHeader>
        <p className="m-0 text-xs text-muted-foreground">{t('settings.history.description')}</p>
        <div className="flex flex-col divide-y divide-border">
          <Toggle
            className="py-3 text-xs justify-between"
            label={<span className={cn({ 'opacity-50': !historyEnabled })}>{t('settings.history.enableHistory')}</span>}
            checked={historyEnabled}
            onChange={(e) => dispatch(settingsActions.setHistoryEnabled(e.target.checked))}
          />
          <div className="flex items-center justify-between py-1.75">
            <span className={cn({ 'opacity-50': !historyEnabled }, 'text-xs')}>
              {t('settings.history.maximumSize')}
            </span>
            <Input
              type="number"
              className="w-38 py-1.5"
              min={1}
              max={10000}
              value={historySize}
              disabled={!historyEnabled}
              onChange={(e) => {
                const value = parseInt(e.target.value, 10);
                if (!isNaN(value)) dispatch(settingsActions.setHistorySize(value));
              }}
            />
          </div>
          <div className="flex items-center justify-between py-1.75">
            <span className={cn({ 'opacity-50': !historyEnabled }, 'text-xs')}>
              {t('settings.history.retentionPeriod')}
            </span>
            <SimpleSelect
              className="w-38 py-1.25"
              options={retentionOptions}
              value={historyRetention}
              disabled={!historyEnabled}
              onChange={(e) => dispatch(settingsActions.setHistoryRetention(e.target.value as HistoryRetention))}
            />
          </div>
        </div>
      </div>
      <McpSettings />
      <div className="flex flex-col gap-4">
        <SettingsHeader>
          <span>{t('settings.project.title')}</span>
        </SettingsHeader>
        <p className="m-0 text-xs text-muted-foreground">{t('settings.project.description')}</p>
        <div className="flex flex-col sm:flex-row gap-2">
          <Button buttonType={ButtonType.PRIMARY} className="flex-1" onClick={handleExportProject}>
            {t('settings.project.exportProject')}
          </Button>
          <Button buttonType={ButtonType.SECONDARY} className="flex-1" onClick={handleImportProject}>
            {t('settings.project.importProject')}
          </Button>
        </div>
      </div>
    </div>
  );
}
