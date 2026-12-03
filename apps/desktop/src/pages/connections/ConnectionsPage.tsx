import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight, Network, Plus, Trash2 } from 'lucide-react';
import { v1DestinationProviders } from '@kloda/sync-core';

import type { BackupDraft } from '../../shared/api/desktop';
import type { DesktopLocation } from '../../shared/navigation/desktop-route';
import { Notice, PageHeader, SectionTitle, StatusPill } from '../../shared/ui/Kit';
import { ProviderIcon } from '../../shared/ui/ProviderIcon';
import { ProviderDetails } from './ProviderDetails';

export function ConnectionsPage({ location, onNavigate }: { location: DesktopLocation; onNavigate(location: DesktopLocation): void }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<BackupDraft | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState(false);
  const getDraft = window.kloda?.getDraft;

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setFailed(false);
    setDraft(null);
    void (async () => {
      try {
        if (!getDraft) throw new Error('native_unsupported');
        const next = await getDraft();
        if (alive) setDraft(next);
      } catch {
        if (alive) setFailed(true);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [getDraft]);

  const removeWebDav = async () => {
    const clearStorage = window.kloda?.clearStorage;
    if (!clearStorage || removing) return;
    if (typeof window.confirm === 'function' && !window.confirm(t('ui.removeConnectionConfirm'))) return;
    setRemoving(true);
    setRemoveError(false);
    try {
      const next = await clearStorage();
      setDraft(next);
      window.dispatchEvent(new Event('kloda:storage-cleared'));
      if (location.page === 'connection-detail') onNavigate({ page: 'connections' });
    } catch {
      setRemoveError(true);
    } finally {
      setRemoving(false);
    }
  };

  const provider = v1DestinationProviders.find((item) => item.id === location.provider);
  const isDetail = location.page === 'connection-detail';
  const isList = location.page === 'connections';
  const configuredCount = !loading && !failed && draft?.storage ? 1 : 0;

  return (
    <main className="connections-page space-y-6">
      <PageHeader
        actions={
          isList ? (
            <button className="pairing-button pairing-button-primary !min-h-10 !px-4 !text-sm" onClick={() => onNavigate({ page: 'connection-add' })} type="button">
              <Plus aria-hidden="true" size={16} />
              {t('ui.addConnection')}
            </button>
          ) : (
            <button
              className="pairing-button !min-h-10 !px-4 !text-sm"
              onClick={() => onNavigate({ page: provider ? 'connection-add' : 'connections' })}
              type="button"
            >
              <ArrowLeft aria-hidden="true" size={16} />
              {t('ui.back')}
            </button>
          )
        }
        body={t('ui.connectionsDescription')}
        title={t(isList ? 'ui.connections' : provider ? `ui.providers.${provider.id}` : 'ui.addConnection')}
      />

      {isList && (
        <>
          <div className="grid grid-cols-2 gap-3 border-b border-border-subtle pb-5">
            <button
              className="rounded-xl bg-[color-mix(in_srgb,var(--brand-base)_10%,var(--surface-1))] p-4 text-start transition-colors hover:bg-surface-2"
              onClick={() => onNavigate(configuredCount > 0 ? { page: 'connection-detail', provider: 'webdav' } : { page: 'connection-add' })}
              type="button"
            >
              <p className="text-2xl font-semibold tabular-nums text-primary-text">{configuredCount}</p>
              <p className="mt-1 text-xs text-secondary-text">{t('ui.statsConfigured')}</p>
            </button>
            <button
              className="rounded-xl bg-surface-2/70 p-4 text-start transition-colors hover:bg-surface-2"
              onClick={() => onNavigate({ page: 'connection-add' })}
              type="button"
            >
              <p className="text-2xl font-semibold tabular-nums text-primary-text">{v1DestinationProviders.length}</p>
              <p className="mt-1 text-xs text-secondary-text">{t('ui.statsAvailableProviders')}</p>
            </button>
          </div>

          {removeError && (
            <Notice role="alert" tone="danger">
              {t('ui.removeConnectionFailed')}
            </Notice>
          )}
          {loading && (
            <p className="text-sm text-secondary-text" role="status">
              {t('pairing.loading')}
            </p>
          )}
          {failed && (
            <Notice role="alert" tone="danger">
              {t('ui.connectionsUnavailable')}
            </Notice>
          )}
          {!loading && !failed && !draft?.storage && (
            <section className="pairing-card connection-empty">
              <Network aria-hidden="true" size={32} />
              <h2>{t('ui.noConnections')}</h2>
              <p>{t('ui.noConnectionsDescription')}</p>
            </section>
          )}
          {!loading && !failed && draft?.storage && (
            <section className="pairing-card grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center gap-3">
                  <ProviderIcon kind="protocol" provider="webdav" />
                  <div className="min-w-0">
                    <h2 className="text-base font-semibold text-primary-text">{t('ui.providers.webdav')}</h2>
                    <StatusPill tone="pending">{t('ui.savedDestination')}</StatusPill>
                  </div>
                </div>
                <p className="truncate rounded-lg bg-surface-2 px-2.5 py-1.5 font-mono text-xs text-secondary-text" title={draft.storage.endpoint}>
                  {draft.storage.endpoint}
                </p>
                {draft.storage.targetPath && <p className="break-all text-xs text-secondary-text">{draft.storage.targetPath}</p>}
                <Notice>{t('ui.savedNotLive')}</Notice>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  className="pairing-button !min-h-10 !px-4 !text-sm"
                  onClick={() => onNavigate({ page: 'connection-detail', provider: 'webdav' })}
                  type="button"
                >
                  {t('ui.details')}
                  <ArrowRight aria-hidden="true" size={16} />
                </button>
                {window.kloda?.clearStorage && (
                  <button
                    className="pairing-button pairing-button-danger !min-h-10 !px-3.5 !text-sm"
                    disabled={removing}
                    onClick={() => void removeWebDav()}
                    type="button"
                  >
                    <Trash2 aria-hidden="true" size={15} />
                    {t('ui.removeConnection')}
                  </button>
                )}
              </div>
            </section>
          )}
        </>
      )}

      {!isList && !provider && (
        <div className="space-y-8">
          {(['protocol', 'cloud'] as const).map((kind) => (
            <section key={kind}>
              <SectionTitle>{t(kind === 'protocol' ? 'ui.protocols' : 'ui.clouds')}</SectionTitle>
              <div className="connection-grid">
                {v1DestinationProviders
                  .filter((item) => item.kind === kind)
                  .map((item) => (
                    <button
                      aria-label={t(`ui.providers.${item.id}`)}
                      className="pairing-card connection-provider"
                      key={item.id}
                      onClick={() => onNavigate({ page: 'connection-add', provider: item.id })}
                      type="button"
                    >
                      <ProviderIcon kind={kind} provider={item.id} />
                      <span>
                        <strong>{t(`ui.providers.${item.id}`)}</strong>
                        <span>{t(item.id === 'webdav' ? 'ui.existingWebdav' : 'ui.notImplemented')}</span>
                      </span>
                      <ArrowRight aria-hidden="true" size={16} />
                    </button>
                  ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {provider && (
        <ProviderDetails
          detail={isDetail}
          draft={!failed ? draft : null}
          failed={failed}
          id={provider.id}
          loading={loading}
          removing={removing}
          onRemoveWebDav={window.kloda?.clearStorage ? () => void removeWebDav() : undefined}
          onWebDav={() => onNavigate({ page: 'backup' })}
        />
      )}
    </main>
  );
}
