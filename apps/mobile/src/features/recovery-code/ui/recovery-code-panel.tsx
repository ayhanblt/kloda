import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, TextInput, View } from 'react-native';
import { Copy, Eye, EyeOff, KeyRound } from 'lucide-react-native';
import { Text } from '../../../shared/ui/text';
import { recoveryGroupCount } from '../../../shared/api/recovery-code';
import { MobilePanel } from '../../../widgets/mobile-surface/ui';
import { PairingButton } from '../../pairing/ui/pairing-button';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { useRecoveryCode } from '../model/use-recovery-code';

const hidden = Array.from({ length: recoveryGroupCount }, () => '••••');

// ADR0029 29/1: shown before the first cloud destination is enabled. The code is masked until "Show code" passes the
// phone's screen lock; two groups typed back confirm it, then `onConfirmed` retries the enable. Without `onCancel` the
// panel only views an already confirmed code (Settings, ADR0029 decision 6); copying is offered while it is shown.
// `confirm` protects destinations enabled before 29/1 (nothing to enable); `renew` shows and confirms a new code.
type Mode = 'enable' | 'confirm' | 'renew';
const confirmLabel: Record<Mode, string> = { enable: 'recovery.confirm', confirm: 'recovery.confirmOnly', renew: 'recovery.renewConfirm' };
export function RecoveryCodePanel({ onConfirmed = () => undefined, onCancel, mode = 'enable' }: { onConfirmed?: () => void; onCancel?: () => void; mode?: Mode }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const model = useRecoveryCode(onConfirmed, Math.random, mode === 'renew');
  const secondInputRef = useRef<TextInput | null>(null);
  const groups = model.groups ?? hidden;
  const filled = model.answers.every((value) => value.trim().length === 4);
  const highlighted = new Set(onCancel && model.confirmable ? model.positions : []);
  const half = Math.ceil(groups.length / 2);
  const orderedIndices = Array.from({ length: half }, (_, row) => [row, row + half]).flat().filter((idx) => idx < groups.length);
  return <MobilePanel>
    <KeyRound size={24} color={colors['text-secondary']} />
    <Text accessibilityRole="header" className="text-base font-inter-semibold text-primary-text">{t(mode === 'renew' ? 'recovery.renewTitleShown' : 'recovery.title')}</Text>
    <Text className="font-sans text-sm text-secondary-text">{t('recovery.body')}</Text>
    <Text className="font-sans text-sm text-secondary-text">{t('recovery.scope')}</Text>
    <Text className="font-inter-semibold text-sm text-primary-text">{t('recovery.warning')}</Text>
    <View accessible accessibilityLabel={model.groups ? t('recovery.codeShown', { code: model.groups.join(', ') }) : t('recovery.codeHidden')}
      className="flex-row flex-wrap rounded-xl border border-border-subtle bg-surface-2 p-2">
      {orderedIndices.map((index) => {
        const isHighlighted = highlighted.has(index);
        return (
          <View key={index} className="w-1/2 p-1">
            <View className={`flex-row items-center gap-1.5 rounded-lg px-2 py-1 ${isHighlighted ? 'border border-brand-line bg-brand-subtle' : ''}`}>
              <Text className={`w-6 font-mono text-xs ${isHighlighted ? 'font-inter-semibold text-brand-text' : 'text-tertiary-text'}`}>
                {index + 1}.
              </Text>
              <Text className={`font-mono text-sm ${isHighlighted ? 'font-inter-semibold text-brand-text' : 'text-primary-text'}`}>
                {groups[index]}
              </Text>
            </View>
          </View>
        );
      })}
    </View>
    <View className="flex-row gap-2">
      <View className="flex-1">
        <PairingButton size="sm" variant="secondary" disabled={model.working} icon={model.groups ? <EyeOff size={16} /> : <Eye size={16} />}
          label={t(model.groups ? 'recovery.hide' : 'recovery.show')} onPress={() => { if (model.groups) model.hide(); else void model.reveal(); }} />
      </View>
      {model.groups && (
        <View className="flex-1">
          <PairingButton size="sm" variant="secondary" disabled={model.working} icon={<Copy size={16} />} label={t('recovery.copy')} onPress={() => { void model.copy(); }} />
        </View>
      )}
    </View>
    {model.copied && <Text accessibilityLiveRegion="polite" className="font-sans text-sm text-secondary-text">{t(Platform.OS === 'ios' ? 'recovery.copiedIos' : 'recovery.copiedAndroid')}</Text>}
    {onCancel && model.confirmable && <>
      <Text className="font-sans text-sm text-secondary-text">{t('recovery.confirmHint')}</Text>
      <View className="flex-row gap-2">
        {model.positions.map((position, index) => (
          <View key={position} className="flex-1 gap-1.5">
            <Text className="font-inter-medium text-xs text-brand-text">{t('recovery.group', { number: position + 1 })}</Text>
            <TextInput
              ref={index === 1 ? secondInputRef : undefined}
              accessibilityLabel={t('recovery.group', { number: position + 1 })}
              editable={!model.working}
              autoCapitalize="characters"
              autoCorrect={false}
              maxLength={4}
              keyboardType={Platform.OS === 'android' ? 'visible-password' : 'default'}
              className="font-mono min-h-[48px] rounded-xl border border-border-subtle bg-surface-1 px-3 py-2 text-center text-base tracking-widest text-primary-text"
              value={model.answers[index]}
              onChangeText={(value) => {
                model.answer(index === 0 ? 0 : 1, value);
                if (index === 0 && value.trim().length === 4) secondInputRef.current?.focus();
              }}
            />
          </View>
        ))}
      </View>
      <PairingButton variant="primary" disabled={model.working || !filled} label={t(confirmLabel[mode])} onPress={() => { void model.confirm(); }} />
    </>}
    {onCancel && <PairingButton variant="tertiary" disabled={model.working} label={t(mode === 'renew' ? 'recovery.renewCancel' : 'ui.conn.cancel')} onPress={onCancel} />}
    {model.error && <Text accessibilityRole="alert" className="font-sans text-sm text-danger-text">
      {t(`transfer.errors.${model.error}`, { defaultValue: t('transfer.errors.outcome_unknown') })}
    </Text>}
  </MobilePanel>;
}
