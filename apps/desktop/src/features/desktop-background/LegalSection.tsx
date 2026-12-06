import { ChevronRight, ExternalLink, FileText, LifeBuoy, Scale, Shield } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { LEGAL_URLS, OPEN_SOURCE_NOTICES } from '../../shared/config/legal';

export function LegalSection() {
  const { t } = useTranslation();
  const [licensesOpen, setLicensesOpen] = useState(false);

  const openExternal = (url: string) => {
    void window.kloda?.openExternal?.(url)?.catch(() => undefined);
  };

  return (
    <>
      <div className="divide-y divide-border-subtle border-t border-border-subtle">
        {(
          [
            ['support', LifeBuoy, LEGAL_URLS.support],
            ['privacyPolicy', Shield, LEGAL_URLS.privacy],
            ['termsOfService', FileText, LEGAL_URLS.terms],
          ] as const
        ).map(([key, Icon, url]) => (
          <button
            className="kloda-row !rounded-none"
            key={key}
            onClick={() => openExternal(url)}
            type="button"
          >
            <Icon aria-hidden="true" className="size-4 shrink-0 text-secondary-text" />
            <span className="min-w-0 flex-1 text-sm font-medium text-primary-text">{t(`ui.${key}`)}</span>
            <ExternalLink aria-hidden="true" className="size-4 shrink-0 text-tertiary-text" />
          </button>
        ))}
        <button
          className="kloda-row !rounded-t-none"
          onClick={() => setLicensesOpen(true)}
          type="button"
        >
          <Scale aria-hidden="true" className="size-4 shrink-0 text-secondary-text" />
          <span className="min-w-0 flex-1 text-sm font-medium text-primary-text">{t('ui.licenses')}</span>
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-tertiary-text" />
        </button>
      </div>

      {licensesOpen && (
        <div
          aria-labelledby="desktop-licenses-title"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] p-4"
          role="dialog"
        >
          <div className="pairing-card flex max-h-[80vh] w-full max-w-2xl flex-col gap-4 !p-6">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-lg font-semibold text-primary-text" id="desktop-licenses-title">
                {t('ui.licensesTitle')}
              </h3>
              <button className="pairing-button !min-h-9 !px-3.5 !text-xs" onClick={() => setLicensesOpen(false)} type="button">
                {t('ui.close')}
              </button>
            </div>
            <pre className="flex-1 overflow-y-auto whitespace-pre-wrap rounded-xl border border-border-subtle bg-surface-2/50 p-4 font-sans text-xs leading-relaxed text-secondary-text">
              {OPEN_SOURCE_NOTICES}
            </pre>
          </div>
        </div>
      )}
    </>
  );
}
