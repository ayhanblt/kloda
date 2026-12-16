import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Clock, Fingerprint, RefreshCw, ShieldCheck, Smartphone, Wifi } from 'lucide-react';

import { Notice, StatusPill, type StatusTone } from '../../shared/ui/Kit';
import { formatCountdown } from './InvitationQr';
import type { DesktopPairingController } from './useDesktopPairing';

export function PairingQuickpanel({ controller }: { controller: DesktopPairingController }) {
  const { t } = useTranslation();
  const { status, error, busy, uncertain, available } = controller;
  const resumable = status?.phase === 'pending' || status?.phase === 'consumed_pending_ack';
  const baseMs = status?.remainingMs;
  const op = status?.operationId;
  const isCounting = baseMs !== undefined && (status?.phase === 'open' || status?.phase === 'reserved');
  const [elapsed, setElapsed] = useState<{ op?: string; baseMs?: number; ms: number }>({ ms: 0 });

  useEffect(() => {
    if (!isCounting || baseMs === undefined) return;
    const tick = window.setInterval(() => {
      setElapsed((prev) => (prev.op === op && prev.baseMs === baseMs ? { op, baseMs, ms: prev.ms + 1000 } : { op, baseMs, ms: 1000 }));
    }, 1000);
    return () => window.clearInterval(tick);
  }, [isCounting, baseMs, op]);

  const remainingMs = baseMs === undefined ? 0 : Math.max(0, baseMs - (elapsed.op === op && elapsed.baseMs === baseMs ? elapsed.ms : 0));

  const phase = status?.phase;
  const tone: StatusTone =
    phase === 'complete'
      ? 'synced'
      : phase === 'open' || phase === 'reserved' || phase === 'connecting'
        ? 'syncing'
        : phase === 'consumed_pending_ack' || phase === 'pending'
          ? 'review'
          : phase === 'invalid' || phase === 'revoked'
            ? 'danger'
            : 'pending';

  return (
    <aside aria-labelledby="pairing-status-title" className="space-y-3">
      <div className="pairing-quickpanel space-y-4">
        <div className="pairing-section-heading !mb-0">
          <ShieldCheck aria-hidden="true" size={18} />
          <h2 id="pairing-status-title">{t('pairing.statusTitle')}</h2>
        </div>
        <p className="pairing-caption">{t('pairing.readOnlyStatus')}</p>

        <dl className="pairing-details !my-2">
          <div>
            <dt>{t('pairing.stateLabel')}</dt>
            <dd>
              <StatusPill aria-live="polite" role="status" tone={tone}>
                {status ? t(`pairing.phases.${status.phase}`) : t('pairing.notObserved')}
              </StatusPill>
            </dd>
          </div>
          {status?.peerName && (
            <div>
              <dt>
                <Smartphone aria-hidden="true" size={14} />
                {t('pairing.phoneName')}
              </dt>
              <dd className="font-medium text-primary-text">{status.peerName}</dd>
            </div>
          )}
          <div>
            <dt>
              <Wifi aria-hidden="true" size={14} />
              {t('pairing.transportLabel')}
            </dt>
            <dd className="text-primary-text">{t('pairing.lanOnly')}</dd>
          </div>
          {isCounting && (
            <div>
              <dt>
                <Clock aria-hidden="true" size={14} />
                {t('pairing.expiresLabel')}
              </dt>
              <dd className="font-semibold tabular-nums text-primary-text">
                {formatCountdown(remainingMs)}
              </dd>
            </div>
          )}
        </dl>

        {phase === 'open' && (
          <p className="flex items-start gap-2 rounded-xl border border-attention-text/25 bg-surface-2/50 px-3 py-2 text-xs text-attention-text">
            <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            <span>{t('pairing.secretWarning')}</span>
          </p>
        )}

        {status?.peerFingerprint && (
          <details className="rounded-xl border border-border-subtle bg-surface-2/40 px-3 py-2 text-xs text-secondary-text">
            <summary className="flex cursor-pointer items-center gap-2 font-medium text-primary-text">
              <Fingerprint aria-hidden="true" size={14} />
              {t('pairing.securityDetails')}
            </summary>
            <div className="mt-2 space-y-1">
              <p>{t('pairing.phoneFingerprint')}</p>
              <code className="block break-all rounded-lg bg-surface-2 px-2 py-1 text-xs text-primary-text">{status.peerFingerprint}</code>
            </div>
          </details>
        )}

        {uncertain && (Boolean(status) || !error) && (
          <Notice role="status" tone="warn">
            {t('pairing.statusUncertain')}
          </Notice>
        )}

        {resumable && (
          <div className="pairing-recovery border-t border-border-subtle pt-3">
            <p className="text-sm text-secondary-text">{t('pairing.resumeDescription')}</p>
            <button
              className="pairing-button pairing-button-primary w-full"
              disabled={Boolean(busy) || !status?.recordId || uncertain}
              onClick={() => {
                if (status?.recordId) void controller.resume(status.recordId);
              }}
              type="button"
            >
              <RefreshCw aria-hidden="true" size={16} />
              {t('pairing.resume')}
            </button>
            {!status?.recordId && <p className="pairing-caption">{t('pairing.recoveryUnavailable')}</p>}
          </div>
        )}

        <button className="pairing-button w-full" disabled={Boolean(busy) || !available} onClick={() => void controller.refresh()} type="button">
          <RefreshCw aria-hidden="true" size={16} />
          {t('pairing.refreshStatus')}
        </button>
      </div>
    </aside>
  );
}
