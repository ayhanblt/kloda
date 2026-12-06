import { AlertTriangle, ExternalLink, Mail, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { buildCrashGithubIssueUrl, buildCrashMailtoUrl, type SanitizedCrashReport } from '../lib/crash-report';

interface Props {
  report: SanitizedCrashReport | null;
  onDismiss: () => void;
}

export function CrashReportDialog({ report, onDismiss }: Props) {
  const { t } = useTranslation();
  if (!report) return null;

  const openUrl = (url: string) => {
    if (window.kloda?.openExternal) {
      void window.kloda.openExternal(url).catch(() => undefined);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div
      aria-labelledby="crash-report-title"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
    >
      <div className="w-full max-w-lg rounded-2xl border border-border-subtle bg-background p-5 shadow-xl">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <AlertTriangle aria-hidden="true" className="size-5 text-danger-text" />
            <h2 className="text-lg font-semibold text-primary-text" id="crash-report-title">
              {t('crashReport.title')}
            </h2>
          </div>
          <button
            aria-label={t('crashReport.dismiss')}
            className="rounded-lg p-1.5 text-secondary-text hover:bg-surface-2"
            onClick={onDismiss}
            type="button"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>

        <p className="mt-2 text-sm text-secondary-text">{t('crashReport.description')}</p>
        <p className="mt-1 text-xs text-tertiary-text">{t('crashReport.privacyNote')}</p>

        <pre className="my-3 max-h-52 overflow-auto whitespace-pre-wrap rounded-xl border border-border-subtle bg-surface-1 p-3 font-mono text-xs text-primary-text">
          {report.body}
        </pre>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            className="inline-flex items-center gap-2 rounded-xl border border-border-strong bg-surface-2 px-4 py-2 text-sm font-medium text-primary-text hover:opacity-90"
            onClick={() => openUrl(buildCrashGithubIssueUrl(report))}
            type="button"
          >
            <ExternalLink aria-hidden="true" className="size-4" />
            {t('crashReport.openGithub')}
          </button>
          <button
            className="inline-flex items-center gap-2 rounded-xl bg-button-brand px-4 py-2 text-sm font-semibold text-on-brand hover:opacity-90"
            onClick={() => openUrl(buildCrashMailtoUrl(report))}
            type="button"
          >
            <Mail aria-hidden="true" className="size-4" />
            {t('crashReport.sendEmail')}
          </button>
        </div>
      </div>
    </div>
  );
}
