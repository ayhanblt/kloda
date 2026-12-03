import { useTranslation } from 'react-i18next';
import { ShieldAlert, Trash2 } from 'lucide-react';
import { v1DestinationProviders, type DestinationProviderId } from '@kloda/sync-core';

import type { BackupDraft } from '../../shared/api/desktop';
import { Notice } from '../../shared/ui/Kit';
import { ProviderIcon } from '../../shared/ui/ProviderIcon';

export function ProviderDetails({
  id,
  detail,
  draft,
  loading,
  failed,
  removing,
  onWebDav,
  onRemoveWebDav,
}: {
  id: DestinationProviderId;
  detail: boolean;
  draft: BackupDraft | null;
  loading: boolean;
  failed: boolean;
  removing?: boolean;
  onWebDav(): void;
  onRemoveWebDav?: () => void;
}) {
  const { t } = useTranslation();
  const bucket = id === 's3-compatible' || id === 'amazon-s3' || id === 'google-cloud-storage';
  const webdav = id === 'webdav';
  const kind = v1DestinationProviders.find((p) => p.id === id)?.kind ?? 'protocol';
  const fields = bucket
    ? ['endpoint', 'region', 'bucket', 'prefix', 'accessKey', 'secretKey']
    : id === 'smb'
      ? ['server', 'share', 'folder', 'username', 'domain']
      : id === 'ftp'
        ? ['server', 'port', 'username', 'password', 'security', 'folder']
        : id === 'sftp'
          ? ['server', 'port', 'username', 'authMethod', 'hostKey', 'folder']
          : ['account', 'folder'];

  return (
    <section className="pairing-card connection-details">
      <div className="flex items-center gap-3">
        <ProviderIcon kind={kind} provider={id} />
        <h2 className="text-xl font-semibold text-primary-text">{t(`ui.providers.${id}`)}</h2>
      </div>
      {webdav ? (
        <>
          <p className="text-sm text-secondary-text">{t('ui.existingWebdavDescription')}</p>
          {detail &&
            (loading ? (
              <p className="text-sm text-secondary-text" role="status">
                {t('pairing.loading')}
              </p>
            ) : failed ? (
              <Notice role="alert" tone="danger">
                {t('ui.connectionsUnavailable')}
              </Notice>
            ) : draft?.storage ? (
              <dl className="connection-fields rounded-xl border border-border-subtle bg-surface-2/50 p-4">
                <div>
                  <dt className="font-semibold text-primary-text">{t('onboarding.endpoint')}</dt>
                  <dd className="font-mono text-xs">{draft.storage.endpoint}</dd>
                </div>
                <div>
                  <dt className="font-semibold text-primary-text">{t('onboarding.targetPath')}</dt>
                  <dd className="font-mono text-xs">{draft.storage.targetPath || '/'}</dd>
                </div>
                <div>
                  <dt className="font-semibold text-primary-text">{t('onboarding.username')}</dt>
                  <dd className="text-xs">{draft.storage.username}</dd>
                </div>
              </dl>
            ) : (
              <p className="text-sm text-secondary-text">{t('ui.noConnections')}</p>
            ))}
          <Notice>{t('ui.savedNotLive')}</Notice>
          <div className="flex flex-wrap items-center gap-3">
            <button className="pairing-button pairing-button-primary" onClick={onWebDav} type="button">
              {t('ui.openWebdav')}
            </button>
            {draft?.storage && onRemoveWebDav && (
              <button
                className="pairing-button pairing-button-danger"
                disabled={removing}
                onClick={onRemoveWebDav}
                type="button"
              >
                <Trash2 aria-hidden="true" size={16} />
                {t('ui.removeConnection')}
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <Notice icon={ShieldAlert} role="status" tone="warn">
            {t('ui.providerUnavailable')}
          </Notice>
          <p className="text-sm text-secondary-text">{t('ui.providerFuture')}</p>
          <fieldset className="connection-fields" disabled>
            <legend>{t('ui.connectionFields')}</legend>
            {fields.map((field) => (
              <label key={field}>
                {t(`ui.fields.${field}`)}
                <input aria-label={t(`ui.fields.${field}`)} placeholder={t('ui.notImplemented')} readOnly value="" />
              </label>
            ))}
          </fieldset>
        </>
      )}
    </section>
  );
}
