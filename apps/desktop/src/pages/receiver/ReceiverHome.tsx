import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Archive, ArrowDownToLine, ChevronRight, FolderLock, QrCode, Settings, Smartphone } from 'lucide-react';

import type { IncomingTransfer } from '../../shared/api/desktop';
import { Notice, SectionTitle, StatusPill } from '../../shared/ui/Kit';

export function ReceiverHome({
  liveTransfers = 0,
  onNavigate,
  onSummaryChange,
}: {
  liveTransfers?: number;
  onNavigate(route: 'pairing' | 'devices' | 'incoming' | 'settings' | 'backups'): void;
  onSummaryChange?: (summary: { devicesTotal: number | null; devicesGranted: number; incomingCount: number | null }) => void;
}) {
  const { t } = useTranslation();
  const [transfers, setTransfers] = useState<readonly IncomingTransfer[]>([]);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const devicesApi = window.kloda?.devices;
        const activityApi = window.kloda?.background?.activity;
        const [devPage, actPage] = await Promise.all([
          devicesApi ? devicesApi.list().catch(() => null) : Promise.resolve(null),
          activityApi ? activityApi().catch(() => null) : Promise.resolve(null),
        ]);
        if (!alive) return;
        const total = devPage ? devPage.items.length : null;
        const granted = devPage ? devPage.items.filter((d) => d.backupScope?.state === 'approved').length : 0;
        const items = actPage?.items ?? [];
        setTransfers(items);
        onSummaryChange?.({
          devicesTotal: total,
          devicesGranted: granted,
          incomingCount: actPage ? items.length : null,
        });
      } catch {
        // Summary stays absent when native bridges are unavailable.
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 3000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [onSummaryChange]);

  const rawActiveTransfers = transfers.filter((item) => item.state !== 'completed' && item.state !== 'interrupted');
  const activeTransfers = liveTransfers > 0 ? rawActiveTransfers : [];
  const completedCount = transfers.filter((item) => item.state === 'completed').length;
  const lead = activeTransfers[0];
  const leadPct = lead
    ? BigInt(lead.totalBytes) === 0n
      ? 0
      : Number((BigInt(lead.receivedBytes) * 10000n) / BigInt(lead.totalBytes)) / 100
    : 0;

  return (
    <main className="receiver-home space-y-6" aria-label={t('receiver.stepsTitle')}>
      {(activeTransfers.length > 0 || completedCount > 0) && (
        <section aria-label={t('ui.homeTransfersTitle')} className="pairing-card flex flex-wrap items-center justify-between gap-4 !p-4">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone={activeTransfers.length > 0 ? 'syncing' : 'synced'}>
                {t(activeTransfers.length > 0 ? 'ui.filterActive' : 'ui.filterCompleted')}
              </StatusPill>
              <p className="truncate text-sm font-medium text-primary-text">
                {lead
                  ? t('ui.homeTransfersActive', { count: activeTransfers.length, name: lead.name })
                  : t('ui.homeTransfersDone', { count: completedCount })}
              </p>
              {lead && <span className="text-xs tabular-nums text-secondary-text">{leadPct.toFixed(0)}%</span>}
            </div>
            {lead && (
              <progress
                aria-label={t('incoming.progressLabel', { name: lead.name })}
                className="kloda-progress"
                max={100}
                value={leadPct}
              />
            )}
          </div>
          <button
            className="pairing-button !min-h-9 !px-3.5 !text-xs"
            onClick={() => onNavigate('incoming')}
            type="button"
          >
            {t('ui.viewAll')}
            <ChevronRight aria-hidden="true" size={14} />
          </button>
        </section>
      )}

      <section>
        <SectionTitle>{t('receiver.stepsTitle')}</SectionTitle>
        <div className="receiver-steps">
          <section className="pairing-card flex flex-col justify-between gap-4">
            <div>
              <p className="pairing-eyebrow text-secondary-text">{t('receiver.step', { number: 1 })}</p>
              <div className="pairing-section-heading mt-2">
                <QrCode aria-hidden="true" size={20} />
                <h3>{t('receiver.pairTitle')}</h3>
              </div>
              <p className="pairing-caption">{t('receiver.pairDescription')}</p>
            </div>
            <div>
              <button className="pairing-button pairing-button-primary" onClick={() => onNavigate('pairing')} type="button">
                {t('receiver.pairAction')}
              </button>
            </div>
          </section>

          <section className="pairing-card flex flex-col justify-between gap-4">
            <div>
              <p className="pairing-eyebrow text-secondary-text">{t('receiver.step', { number: 2 })}</p>
              <div className="pairing-section-heading mt-2">
                <FolderLock aria-hidden="true" size={20} />
                <h3>{t('receiver.accessTitle')}</h3>
              </div>
              <p className="pairing-caption">{t('receiver.accessDescription')}</p>
            </div>
            <div>
              <button className="pairing-button" onClick={() => onNavigate('devices')} type="button">
                {t('receiver.accessAction')}
              </button>
            </div>
          </section>
        </div>
      </section>

      <Notice>{t('receiver.trustBoundary')}</Notice>

      <div className="receiver-destinations">
        {(
          [
            ['devices', Smartphone, 'devicesTitle', 'devicesDescription'],
            ['incoming', ArrowDownToLine, 'incomingTitle', 'incomingDescription'],
            ['backups', Archive, 'backupsTitle', 'backupsDescription'],
            ['settings', Settings, 'settingsNavigation', 'settingsDescription'],
          ] as const
        ).map(([route, Icon, title, description]) => (
          <button className="pairing-card receiver-destination transition-colors" key={route} onClick={() => onNavigate(route)} type="button">
            <Icon aria-hidden="true" className="mt-0.5 text-secondary-text" size={20} strokeWidth={1.75} />
            <span className="min-w-0 flex-1">
              <strong className="text-sm font-semibold text-primary-text">{t(`receiver.${title}`)}</strong>
              <span className="pairing-caption mt-1">{t(`receiver.${description}`)}</span>
            </span>
          </button>
        ))}
      </div>
    </main>
  );
}
