import { useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, ArrowRight, FolderLock } from 'lucide-react';

import type { BackgroundStatus } from '../../shared/api/desktop';
import { Brand } from '../../shared/ui/Brand';
import { IntroIllustration, type IntroStepIndex } from './IntroIllustration';

const TOTAL_STEPS = 4;

const STEP_KEYS: readonly { titleKey: string; bodyKey: string }[] = [
  { titleKey: 'ui.welcomeTitle', bodyKey: 'ui.welcomeDescription' },
  { titleKey: 'ui.introStep2Title', bodyKey: 'ui.introStep2Body' },
  { titleKey: 'ui.introStep3Title', bodyKey: 'ui.introStep3Body' },
  { titleKey: 'ui.introStep4Title', bodyKey: 'ui.introStep4Body' },
];

export function DesktopWelcome({
  autostartEnabled = false,
  autostartReason,
  autostartSupported = false,
  onStart,
  onSkip,
  onAccess,
}: {
  autostartEnabled?: boolean;
  autostartReason?: BackgroundStatus['autostart']['reason'];
  autostartSupported?: boolean;
  onStart(): void;
  onSkip(): void;
  onAccess(): void;
}) {
  const { t } = useTranslation();
  const [step, setStep] = useState<IntroStepIndex>(0);
  const [busy, setBusy] = useState(false);
  const [localAutostart, setLocalAutostart] = useState<boolean | null>(null);
  const [localReason, setLocalReason] = useState<BackgroundStatus['autostart']['reason'] | null>(null);
  const [toggleNotApplied, setToggleNotApplied] = useState(false);
  const checked = localAutostart ?? autostartEnabled;
  const effectiveReason = localReason ?? autostartReason;
  const bg = window.kloda?.background;
  const active = STEP_KEYS[step];
  const isLast = step === TOTAL_STEPS - 1;

  const goPrev = () => {
    setStep((current) => (current > 0 ? ((current - 1) as IntroStepIndex) : current));
  };

  const goNext = () => {
    setStep((current) => (current < TOTAL_STEPS - 1 ? ((current + 1) as IntroStepIndex) : current));
  };

  const handleIntroKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      goPrev();
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      goNext();
    }
  };

  const toggleAutostart = async (next: boolean) => {
    if (!bg || busy) return;
    setBusy(true);
    setToggleNotApplied(false);
    try {
      const updated = await bg.setAutostart(next);
      setLocalAutostart(updated.autostart.enabled);
      setLocalReason(updated.autostart.reason ?? null);
      setToggleNotApplied(next && !updated.autostart.enabled && !updated.autostart.reason);
    } catch {
      setToggleNotApplied(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="desktop-welcome" onKeyDown={handleIntroKeyDown}>
      <div className="welcome-intro-header mb-4 flex items-center justify-between gap-4">
        <Brand />
        <span className="text-xs font-medium text-tertiary-text">
          {t('ui.introStepCounter', { current: step + 1, total: TOTAL_STEPS })}
        </span>
      </div>

      <div className="welcome-intro-stage aspect-[260/220] w-full overflow-hidden rounded-3xl border border-border-subtle bg-surface-1">
        <IntroIllustration step={step} />
      </div>

      <section aria-label={t('ui.brand')} className="welcome-intro-copy" tabIndex={0}>
        <div className="mt-5 min-h-[164px]">
          <h1 className="!mt-0 !text-[28px] !leading-tight">{t(active.titleKey)}</h1>
          <p className="!mt-2.5 text-sm leading-6 text-secondary-text">{t(active.bodyKey)}</p>
          {isLast && (
            <p className="!mt-2 text-xs leading-5 text-tertiary-text">{t('ui.introPermissionNote')}</p>
          )}
        </div>

        <div className="mt-4 flex items-center justify-between gap-3">
          <button
            aria-label={t('ui.introBack')}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border-subtle bg-surface-2 text-primary-text disabled:opacity-40"
            disabled={step === 0}
            onClick={goPrev}
            type="button"
          >
            <ArrowLeft aria-hidden="true" size={16} />
          </button>

          <div className="flex items-center gap-2">
            {STEP_KEYS.map((_, idx) => {
              const selected = idx === step;
              return (
                <button
                  aria-label={t('ui.introStepCounter', { current: idx + 1, total: TOTAL_STEPS })}
                  aria-pressed={selected}
                  className={`h-2 rounded-full transition-all ${selected ? 'w-6 bg-button-brand' : 'w-2 bg-border-strong'}`}
                  key={idx}
                  onClick={() => setStep(idx as IntroStepIndex)}
                  type="button"
                />
              );
            })}
          </div>

          <button
            aria-label={t('ui.introNext')}
            className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full bg-button-brand px-4 text-sm font-semibold text-on-brand disabled:opacity-40"
            disabled={isLast}
            onClick={goNext}
            type="button"
          >
            <span>{t('ui.introNext')}</span>
            <ArrowRight aria-hidden="true" size={16} />
          </button>
        </div>
      </section>

      <section className="pairing-card welcome-actions h-full justify-between !gap-3.5 !p-6" aria-label={t('ui.setup')}>
        <div className="space-y-3.5">
          <div className="space-y-2">
            <p className="text-sm font-semibold text-primary-text">{t('receiver.accessTitle')}</p>
            <button className="pairing-button w-full" onClick={onAccess} type="button">
              <FolderLock aria-hidden="true" size={18} />
              {t('receiver.accessAction')}
            </button>
            <p className="text-[11px] leading-4 text-tertiary-text">{t('receiver.accessDescription')}</p>
          </div>

          <label className="relative flex min-h-12 cursor-pointer items-center justify-between gap-3 border-y border-border-subtle py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-primary-text">{t('background.loginLabel')}</span>
              <span className="block text-[11px] leading-4 text-tertiary-text">
                {t(checked ? 'background.loginEnabled' : 'background.loginDisabled')}
              </span>
            </span>
            <span className="relative inline-flex shrink-0 items-center">
              <input
                aria-label={t('background.loginLabel')}
                checked={checked}
                className="kloda-switch-input"
                disabled={busy || !bg || !autostartSupported}
                onChange={(event) => void toggleAutostart(event.target.checked)}
                type="checkbox"
              />
              <span aria-hidden="true" className="kloda-switch-track">
                <span className="kloda-switch-thumb" />
              </span>
            </span>
          </label>

          {toggleNotApplied && <p className="text-[11px] leading-4 text-attention-text">{t('background.loginNotApplied')}</p>}
          {effectiveReason && <p className="text-[11px] leading-4 text-attention-text">{t(`background.loginReasons.${effectiveReason}`)}</p>}
        </div>

        <div className="space-y-2 pt-1">
          <button className="pairing-button pairing-button-primary !min-h-[48px] w-full" onClick={onStart} type="button">
            {t('ui.startSetup')}
          </button>
          <button className="pairing-button pairing-button-quiet !min-h-10 w-full !text-sm" onClick={onSkip} type="button">
            {t('ui.skipSetup')}
          </button>
          <p className="text-center text-[11px] leading-4 text-tertiary-text">{t('receiver.trustBoundary')}</p>
          <p className="text-center text-[11px] leading-4 text-tertiary-text">{t('ui.skipDescription')}</p>
        </div>
      </section>
    </main>
  );
}
