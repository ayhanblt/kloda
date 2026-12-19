import { useContext, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { Pressable, View, type GestureResponderEvent } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { PairingButton } from '../../../features/pairing/ui/pairing-button';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { KlodaLogo } from '../../../shared/ui/logo';
import { Text } from '../../../shared/ui/text';
import { IntroIllustration } from './intro-illustrations';

const TOTAL_STEPS = 4;
const SWIPE_THRESHOLD = 48;

type IntroStepIndex = 0 | 1 | 2 | 3;

const STEP_KEYS: readonly { titleKey: string; bodyKey: string }[] = [
  { titleKey: 'ui.setup.introTitle', bodyKey: 'ui.setup.introBody' },
  { titleKey: 'ui.setup.introStep2Title', bodyKey: 'ui.setup.introStep2Body' },
  { titleKey: 'ui.setup.introStep3Title', bodyKey: 'ui.setup.introStep3Body' },
  { titleKey: 'ui.setup.introStep4Title', bodyKey: 'ui.setup.introStep4Body' },
];

export function IntroPage({ onStart }: { onStart: () => void }) {
  const { t } = useTranslation();
  const c = useThemeColors();
  const insets = useContext(SafeAreaInsetsContext);
  const [step, setStep] = useState<IntroStepIndex>(0);
  const touchStartX = useRef<number | null>(null);

  const isLast = step === TOTAL_STEPS - 1;
  const active = STEP_KEYS[step];

  const goPrev = () => {
    setStep((current) => (current > 0 ? ((current - 1) as IntroStepIndex) : current));
  };

  const goNext = () => {
    setStep((current) => (current < TOTAL_STEPS - 1 ? ((current + 1) as IntroStepIndex) : current));
  };

  const handleTouchStart = (event: GestureResponderEvent) => {
    touchStartX.current = event.nativeEvent.pageX;
  };

  const handleTouchEnd = (event: GestureResponderEvent) => {
    if (touchStartX.current === null) return;
    const dx = event.nativeEvent.pageX - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(dx) < SWIPE_THRESHOLD) return;
    if (dx < 0) goNext();
    else goPrev();
  };

  return (
    <View
      className="flex-1 bg-background"
      style={{
        paddingTop: (insets?.top ?? 0) + 12,
        paddingBottom: Math.max(insets?.bottom ?? 0, 16) + 16,
      }}
    >
      {/* Üst çubuk */}
      <View className="flex-row items-center justify-between px-5 pb-2">
        <View className="h-10 w-10 items-start justify-center">
          {step > 0 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('ui.setup.introBack')}
              onPress={goPrev}
              className="h-10 w-10 items-center justify-center rounded-full bg-surface-2 active:opacity-75"
            >
              <ArrowLeft size={18} color={c['text-primary']} />
            </Pressable>
          )}
        </View>
        <KlodaLogo />
        <View className="w-10 items-end justify-center">
          <Text className="font-sans text-xs font-inter-medium text-tertiary-text">
            {t('ui.setup.introStepCounter', { current: step + 1, total: TOTAL_STEPS })}
          </Text>
        </View>
      </View>

      {/* İllüstrasyon + metin (kaydırılabilir) */}
      <View
        className="flex-1 justify-center px-6"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        <View className="aspect-[260/220] w-full overflow-hidden rounded-3xl border border-border-subtle bg-surface-1">
          <IntroIllustration step={step} />
        </View>
        <View className="mt-7 items-center gap-3 px-2">
          <Text
            accessibilityRole="header"
            className="text-center text-[26px] font-inter-semibold leading-[32px] tracking-tight text-primary-text"
          >
            {t(active.titleKey)}
          </Text>
          <Text className="max-w-[330px] text-center font-sans text-sm leading-5 text-secondary-text">
            {t(active.bodyKey)}
          </Text>
          {isLast && (
            <Text className="mt-1 max-w-[300px] text-center font-sans text-xs leading-4 text-tertiary-text">
              {t('ui.setup.introPermissionNote')}
            </Text>
          )}
        </View>
      </View>

      {/* Alt nokta göstergesi + aksiyonlar */}
      <View className="px-6 pt-3">
        <View className="flex-row items-center justify-center gap-2 pb-5">
          {STEP_KEYS.map((_, idx) => {
            const selected = idx === step;
            return (
              <Pressable
                key={idx}
                accessibilityRole="button"
                accessibilityLabel={t('ui.setup.introStepCounter', { current: idx + 1, total: TOTAL_STEPS })}
                accessibilityState={{ selected }}
                onPress={() => setStep(idx as IntroStepIndex)}
                hitSlop={8}
                className={`h-2 rounded-full ${selected ? 'w-6 bg-button-brand' : 'w-2 bg-border-strong'}`}
              />
            );
          })}
        </View>

        {!isLast ? (
          <View className="flex-row items-center justify-between">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('ui.setup.introSkip')}
              onPress={onStart}
              className="px-2 py-3 active:opacity-70"
            >
              <Text className="text-sm font-inter-medium text-secondary-text">
                {t('ui.setup.introSkip')}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('ui.common.next')}
              onPress={goNext}
              className="min-h-[48px] flex-row items-center gap-2 rounded-2xl bg-button-brand px-6 py-3 active:opacity-85"
            >
              <Text className="text-sm font-inter-semibold text-on-brand">{t('ui.common.next')}</Text>
              <ArrowRight size={16} color={c['on-brand']} />
            </Pressable>
          </View>
        ) : (
          <PairingButton
            variant="primary"
            size="lg"
            label={t('ui.setup.introStart')}
            onPress={onStart}
          />
        )}
      </View>
    </View>
  );
}
