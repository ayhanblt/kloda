import { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface QuitConfirmDialogProps {
  open: boolean;
  active: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function QuitConfirmDialog({ open, active, onCancel, onConfirm }: QuitConfirmDialogProps) {
  const { t } = useTranslation();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div
      aria-labelledby="quit-confirm-title"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
    >
      <div className="w-full max-w-md rounded-2xl border border-border-subtle bg-background p-5 shadow-xl">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <AlertTriangle aria-hidden="true" className="size-5 text-attention-base" />
            <h2 className="text-lg font-semibold text-primary-text" id="quit-confirm-title">
              {t('background.quitModal.title')}
            </h2>
          </div>
          <button
            aria-label={t('background.quitModal.cancel')}
            className="rounded-lg p-1.5 text-secondary-text hover:bg-surface-2"
            onClick={onCancel}
            type="button"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>

        <p className="mt-3 text-sm leading-relaxed text-primary-text">{t('background.quitModal.message')}</p>
        <p className="mt-2 text-xs leading-relaxed text-secondary-text">
          {t(active ? 'background.quitModal.detailActive' : 'background.quitModal.detailIdle')}
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
          <button
            className="inline-flex items-center justify-center rounded-xl border border-border-strong bg-surface-2 px-4 py-2 text-sm font-medium text-primary-text hover:opacity-90"
            onClick={onCancel}
            type="button"
          >
            {t('background.quitModal.cancel')}
          </button>
          <button
            className="inline-flex items-center justify-center rounded-xl bg-button-brand px-4 py-2 text-sm font-semibold text-on-brand hover:opacity-90"
            onClick={onConfirm}
            type="button"
          >
            {t('background.quitModal.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}
