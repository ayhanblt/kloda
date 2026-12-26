import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileDown } from 'lucide-react';

import type { IncomingActivityPage, IncomingTransfer } from '../../shared/api/desktop';
import { pairingErrorCode, type PairingErrorCode } from '../../shared/api/pairing';
import { Notice, PageHeader, StatusPill, type StatusTone } from '../../shared/ui/Kit';

export function IncomingActivity() {
  const { t } = useTranslation();
  const [page, setPage] = useState<IncomingActivityPage | null>(null);
  const [cursor, setCursor] = useState<string>();
  const [previous, setPrevious] = useState<(string | undefined)[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState<PairingErrorCode | null>(null);
  const readPage = window.kloda?.background?.activity;

  useEffect(() => {
    let alive = true;
    let pending = false;
    const read = async (showSpinner: boolean) => {
      if (pending) return;
      pending = true;
      if (showSpinner) setInitialLoading(true);
      try {
        if (!readPage) throw { code: 'native_unsupported' };
        const next = await readPage(cursor);
        if (alive) {
          setPage(next);
          setError(null);
        }
      } catch (reason) {
        if (alive) setError(pairingErrorCode(reason));
      } finally {
        pending = false;
        if (alive) setInitialLoading(false);
      }
    };
    void read(true);
    const timer = window.setInterval(() => void read(false), 1500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [readPage, cursor, refresh]);

  const changePage = (next: string | undefined) => {
    setPage(null);
    setError(null);
    setInitialLoading(true);
    setCursor(next);
  };

  const items = (page?.items ?? []).filter((item) => !item.name.startsWith('kloda-photo-v1-') || item.state === 'interrupted');
  const completedCount = items.filter((item) => item.state === 'completed').length;
  const activeCount = items.filter((item) => item.state !== 'completed' && item.state !== 'interrupted').length;

  return (
    <main className="space-y-4">
      <PageHeader body={t('incoming.description')} title={t('incoming.title')} />

      {page && items.length > 0 && (
        <div className="flex flex-wrap items-center gap-6 border-b border-border-subtle pb-3 text-xs text-secondary-text">
          <span>
            <strong className="mr-1.5 text-base font-semibold tabular-nums text-primary-text">{items.length}</strong>
            {t('ui.statsTotal')}
          </span>
          <span>
            <strong className="mr-1.5 text-base font-semibold tabular-nums text-primary-text">{activeCount}</strong>
            {t('ui.filterActive')}
          </span>
          <span>
            <strong className="mr-1.5 text-base font-semibold tabular-nums text-primary-text">{completedCount}</strong>
            {t('ui.filterCompleted')}
          </span>
        </div>
      )}

      {error && (
        <Notice role="alert" tone="danger">
          {t(`pairing.errors.${error}`)}
        </Notice>
      )}
      {(error || (page && !page.receiverAvailable)) && (
        <Notice role="status" tone="warn">
          {t('incoming.unavailable')}
        </Notice>
      )}
      {!error && page?.errorCode && (
        <Notice role="alert" tone="danger">
          {t('incoming.receiverError')} {t(`pairing.errors.${page.errorCode}`)}
        </Notice>
      )}
      {initialLoading && !page && (
        <p className="text-sm text-secondary-text" role="status">
          {t('incoming.loading')}
        </p>
      )}

      {page && (
        <>
          {!error && items.length === 0 && (
            <div className="pairing-card py-10 text-center text-secondary-text" role="status">
              <FileDown aria-hidden="true" className="mx-auto mb-3 opacity-60" size={32} />
              <p className="text-sm font-medium text-primary-text">{t('incoming.empty')}</p>
            </div>
          )}
          {items.length > 0 && (
            <ul aria-label={t('incoming.listLabel')} className="pairing-card divide-y divide-border-subtle !p-0">
              {items.map((item) => (
                <IncomingRow item={item} key={item.id} stale={Boolean(error) || !page.receiverAvailable} />
              ))}
            </ul>
          )}
        </>
      )}

      <p className="text-[11px] leading-4 text-tertiary-text">
        <span>{t('incoming.noAuthority')}</span> <span>{t('incoming.missingMetadata')}</span>
      </p>

      <div className="flex flex-wrap gap-2 pt-1">
        <button
          className="pairing-button !min-h-9 !px-3.5 !text-xs"
          disabled={initialLoading || previous.length === 0}
          onClick={() => {
            changePage(previous.at(-1));
            setPrevious((pages) => pages.slice(0, -1));
          }}
          type="button"
        >
          {t('incoming.previous')}
        </button>
        <button
          className="pairing-button !min-h-9 !px-3.5 !text-xs"
          disabled={initialLoading || Boolean(error) || !page?.nextCursor}
          onClick={() => {
            if (!page?.nextCursor) return;
            setPrevious((pages) => [...pages, cursor]);
            changePage(page.nextCursor);
          }}
          type="button"
        >
          {t('incoming.next')}
        </button>
        <button className="pairing-button !min-h-9 !px-3.5 !text-xs" disabled={initialLoading} onClick={() => setRefresh((value) => value + 1)} type="button">
          {t('incoming.refresh')}
        </button>
      </div>
    </main>
  );
}

function IncomingRow({ item, stale }: { item: IncomingTransfer; stale: boolean }) {
  const { t } = useTranslation();
  const received = BigInt(item.receivedBytes);
  const total = BigInt(item.totalBytes);
  const percentage = total === 0n ? (item.state === 'completed' ? 100 : 0) : Number((received * 10000n) / total) / 100;
  const byteLabel = t('incoming.bytes', { received: item.receivedBytes, total: item.totalBytes });
  const tone: StatusTone = item.state === 'completed' ? 'synced' : item.state === 'interrupted' ? 'neutral' : stale ? 'pending' : 'syncing';

  return (
    <li className="space-y-1.5 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-medium text-primary-text">
            <bdi>{item.name}</bdi>
          </h2>
          <p className="text-xs tabular-nums text-secondary-text">{byteLabel}</p>
        </div>
        <StatusPill tone={tone}>{t(`incoming.states.${item.state}`)}</StatusPill>
      </div>

      {item.state === 'interrupted' && (
        <p className="text-[11px] text-secondary-text">{t('incoming.interrupted')}</p>
      )}
      {item.state !== 'completed' && item.state !== 'interrupted' && (
        <>
          <progress
            aria-label={t('incoming.progressLabel', { name: item.name })}
            aria-valuetext={byteLabel}
            className="kloda-progress !h-1"
            max={100}
            value={percentage}
          />
          <p className="text-[11px] text-secondary-text">{t(stale ? 'incoming.stalePending' : 'incoming.pending')}</p>
        </>
      )}

      <details className="text-[11px] text-tertiary-text">
        <summary className="cursor-pointer select-none hover:text-secondary-text">{t('ui.detailsToggle')}</summary>
        <div className="mt-1 space-y-0.5 break-all">
          <p>
            {t('incoming.device')} <code dir="ltr">{item.deviceFingerprint}</code>
          </p>
          <p>
            {t('incoming.operation')} <code dir="ltr">{item.id}</code>
          </p>
        </div>
      </details>
    </li>
  );
}
