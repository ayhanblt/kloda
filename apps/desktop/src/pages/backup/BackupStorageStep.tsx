import { useTranslation } from 'react-i18next';
import { ArrowLeft, Check } from 'lucide-react';

import { Notice } from '../../shared/ui/Kit';

export function BackupStorageStep({
  storage,
  storageTested,
  onEdit,
  onTest,
  onStart,
  onBack,
}: {
  storage: { endpoint: string; password: string; targetPath: string; username: string };
  storageTested: boolean;
  onEdit(field: 'endpoint' | 'password' | 'targetPath' | 'username', value: string): void;
  onTest(): void;
  onStart(): void;
  onBack(): void;
}) {
  const { t } = useTranslation();
  return (
    <section className="pairing-card max-w-2xl space-y-5">
      <div>
        <h2 className="text-xl font-semibold text-primary-text">{t('onboarding.storageTitle')}</h2>
        <p className="mt-1 text-sm text-secondary-text">{t('onboarding.storageDescription')}</p>
      </div>

      <div className="grid gap-4">
        {(['endpoint', 'targetPath', 'username', 'password'] as const).map((field) => (
          <label className="grid gap-1.5 text-sm font-medium text-primary-text" key={field}>
            {t(`onboarding.${field}`)}
            <input
              aria-describedby={field === 'endpoint' || field === 'targetPath' ? `desktop-webdav-hint-${field}` : undefined}
              aria-label={t(`onboarding.${field}`)}
              className="min-h-11 rounded-xl border border-border-subtle bg-surface-2/50 px-3 py-2 text-primary-text"
              onChange={(event) => onEdit(field, event.target.value)}
              type={field === 'password' ? 'password' : 'text'}
              value={storage[field]}
            />
            {(field === 'endpoint' || field === 'targetPath') && (
              <span className="text-xs font-normal text-secondary-text" id={`desktop-webdav-hint-${field}`}>
                {t(`onboarding.webdavHints.${field}`)}
              </span>
            )}
          </label>
        ))}
      </div>

      <Notice>{t('onboarding.webdavHints.security')}</Notice>

      {storageTested && (
        <Notice icon={Check} role="status" tone="ok">
          {t('onboarding.verified')}
        </Notice>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button className="pairing-button" onClick={onTest} type="button">
          {t('onboarding.testConnection')}
        </button>
        <button className="pairing-button pairing-button-primary" disabled={!storageTested} onClick={onStart} type="button">
          {t('onboarding.startBackup')}
        </button>
        <button className="pairing-button pairing-button-quiet" onClick={onBack} type="button">
          <ArrowLeft aria-hidden="true" size={16} />
          {t('onboarding.back')}
        </button>
      </div>
    </section>
  );
}
