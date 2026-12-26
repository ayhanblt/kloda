import { RotateCcw, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { BackupVersion } from '../../shared/api/desktop';
import { Notice, StatusPill, type StatusTone } from '../../shared/ui/Kit';

export function BackupVersionRow({
  item,
  trash,
  selected,
  disabled,
  eligible,
  error,
  failureText,
  onToggleSelect,
  onAction,
}: {
  item: BackupVersion;
  trash: boolean;
  selected: boolean;
  disabled: boolean;
  eligible: boolean;
  error: boolean;
  failureText: (code: string) => string;
  onToggleSelect: (checked: boolean) => void;
  onAction: () => void;
}) {
  const { t } = useTranslation();
  const stateTone: StatusTone = error ? 'pending' : item.state === 'active' ? 'synced' : item.state === 'trash' ? 'review' : 'danger';

  return (
    <li className="space-y-2 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
          <input
            checked={selected}
            disabled={disabled || !eligible}
            onChange={(event) => onToggleSelect(event.target.checked)}
            type="checkbox"
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-primary-text">
              <bdi>{item.displayName ?? item.name}</bdi>
            </span>
            <span className="block text-xs text-secondary-text">
              {t(`backups.kinds.${item.kind}`)} · {t(item.kind === 'photos' ? 'backups.manifestBytes' : 'backups.bytes', { bytes: item.size })}
            </span>
          </span>
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill tone={stateTone}>{t(error ? 'backups.stale' : `backups.states.${item.state}`)}</StatusPill>
          <button
            className={`pairing-button !min-h-8 !px-2.5 !text-xs ${trash ? '' : 'pairing-button-danger'}`}
            disabled={disabled || !eligible}
            onClick={onAction}
            type="button"
          >
            {trash ? <RotateCcw aria-hidden="true" size={13} /> : <Trash2 aria-hidden="true" size={13} />}
            {t(trash ? 'backups.restoreOne' : 'backups.deleteOne')}
          </button>
        </div>
      </div>

      {trash && <BackupDeadline item={item} />}

      {item.errorCode && (
        <Notice role="alert" tone="danger">
          {failureText(item.errorCode)}
        </Notice>
      )}

      <details className="pl-7 text-[11px] text-tertiary-text">
        <summary className="cursor-pointer select-none hover:text-secondary-text">{t('ui.detailsToggle')}</summary>
        <div className="mt-1 space-y-0.5 break-all">
          <p>
            {t('incoming.device')} <code dir="ltr">{item.deviceFingerprint}</code>
          </p>
          <p>
            {t('backups.version')} <code dir="ltr">{item.sourceRevision}</code>
          </p>
          <p>
            {t('incoming.operation')} <code dir="ltr">{item.id}</code>
          </p>
        </div>
      </details>
    </li>
  );
}

function BackupDeadline({ item }: { item: BackupVersion }) {
  const { t, i18n } = useTranslation();
  const date = item.expiresAt ? new Date(Number(item.expiresAt)) : null;
  return (
    <p className="pl-7 text-xs text-secondary-text">
      {t('backups.deadline')}{' '}
      {date && Number.isFinite(date.getTime()) ? (
        <time dateTime={date.toISOString()}>{date.toLocaleString(i18n.resolvedLanguage)}</time>
      ) : (
        t('backups.unknownDeadline')
      )}
    </p>
  );
}
