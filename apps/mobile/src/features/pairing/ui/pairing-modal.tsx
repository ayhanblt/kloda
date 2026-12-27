import { useContext, useState } from 'react';
import { Monitor, ShieldAlert } from 'lucide-react-native';
import { cssInterop } from 'nativewind';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Modal, Pressable, ScrollView, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import Animated, { FadeIn } from 'react-native-reanimated';

import { useThemeColors } from '../../../shared/theme/theme-provider';
import { Text } from '../../../shared/ui/text';
import type { PairingSnapshot } from '../model/pairing-controller';
import { PairingButton } from './pairing-button';
import { PairingSpinnerRing } from './pairing-spinner';

const ModalSurface = cssInterop(Animated.View, { className: 'style' });

interface Props {
  snapshot: PairingSnapshot;
  onCancel: () => void;
  onResume: () => void;
  onRefresh: () => void;
  onLeave: () => void;
  onResetLocal?: () => void;
  onDecide: (decision: 'approve' | 'deny', operationId: string, generation: string) => void;
}

function truncateFingerprint(fp: string): string {
  return fp.length > 22 ? `${fp.slice(0, 12)}…${fp.slice(-8)}` : fp;
}

export function PairingModal({ snapshot, onCancel, onResume, onRefresh, onLeave, onResetLocal, onDecide }: Props) {
  const colors = useThemeColors();
  const { t } = useTranslation();
  const insets = useContext(SafeAreaInsetsContext) ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const [fpExpanded, setFpExpanded] = useState(false);

  const { status, action, uncertain, error } = snapshot;
  const repair = status?.phase === 'connecting' && status.repairRequired;
  const operationId = status?.operationId;
  const generation = status?.candidateGeneration;
  const canDecide = repair && !!operationId && !!generation && !!status?.peerFingerprint && !action && !uncertain;
  const phase = status?.phase ?? 'connecting';
  const deciding = repair && (action === 'approve' || action === 'deny');
  const canResetLocal = uncertain && !operationId && !action && !!onResetLocal
    && (error === 'continuity_lost' || error === 'identity_unavailable' || error === 'storage_failure');
  const copy = action === 'remove' ? 'pairing.unpairWorking' : deciding ? 'pairing.repairWorking' : null;
  const isWaitingApproval = !repair && !uncertain && !error && action !== 'remove'
    && ['connecting', 'reserved', 'pending', 'consumed_pending_ack'].includes(phase);

  return (
    <Modal animationType="fade" statusBarTranslucent transparent visible onRequestClose={onLeave}>
      <ModalSurface
        entering={FadeIn.duration(180)}
        className="flex-1 justify-center bg-black/70 px-5"
        style={{ paddingTop: Math.max(20, insets.top + 12), paddingBottom: Math.max(20, insets.bottom + 12) }}
        accessibilityViewIsModal
        importantForAccessibility="yes"
      >
        <View className="max-h-[92%] overflow-hidden rounded-3xl border border-border-strong bg-surface-1">
          {isWaitingApproval ? (
            <ScrollView contentContainerClassName="gap-4 p-5" contentContainerStyle={{ paddingBottom: Math.max(20, insets.bottom + 12) }}>
              <View className="flex-row items-center justify-between">
                <View className="flex-row items-center gap-1.5">
                  <View className="h-1.5 w-5 rounded-full bg-brand" />
                  <View className="h-1.5 w-5 rounded-full bg-border-subtle" />
                </View>
                <Text className="text-xs font-inter-medium text-tertiary-text">
                  {t('pairing.stepProgress', { current: 1, total: 2 })}
                </Text>
              </View>

              <View className="items-center gap-3 pt-2">
                <PairingSpinnerRing
                  color={colors['brand-base']}
                  trackColor={colors['border-subtle']}
                  accessibilityLabel={t('pairing.working')}
                >
                  <Monitor color={colors['brand-base']} size={24} />
                </PairingSpinnerRing>
                <View className="items-center gap-1 px-1 pt-1">
                  <Text accessibilityRole="header" className="text-center text-lg font-inter-semibold leading-6 text-primary-text">
                    {t(`pairing.phases.${phase}.title`)}
                  </Text>
                  <Text className="text-center font-sans text-xs leading-5 text-secondary-text">
                    {t(`pairing.phases.${phase}.description`)}
                  </Text>
                  {status?.peerName && (
                    <Text className="pt-0.5 text-center text-sm font-inter-semibold text-primary-text">
                      {status.peerName}
                    </Text>
                  )}
                </View>
              </View>

              {status?.peerFingerprint && (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setFpExpanded((prev) => !prev)}
                  className="gap-2 rounded-xl border border-border-subtle bg-surface-2 px-3 py-2.5 active:opacity-80"
                >
                  <View className="flex-row items-center justify-between gap-2">
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text className="text-xs font-inter-medium text-tertiary-text">{t('pairing.peerFingerprint')}</Text>
                      <Text numberOfLines={1} className="font-mono text-xs text-primary-text">
                        {truncateFingerprint(status.peerFingerprint)}
                      </Text>
                    </View>
                    <View className="rounded-lg border border-border-subtle bg-surface-1 px-2 py-1">
                      <Text className="text-xs font-inter-medium text-brand-text">
                        {t(fpExpanded ? 'pairing.hideFullFingerprint' : 'pairing.showFullFingerprint')}
                      </Text>
                    </View>
                  </View>
                  {fpExpanded && (
                    <Text selectable className="border-t border-border-subtle pt-2 font-mono text-xs leading-5 text-secondary-text">
                      {status.peerFingerprint}
                    </Text>
                  )}
                </Pressable>
              )}

              <View className="gap-2 pt-1">
                <PairingButton
                  label={t('pairing.cancel')}
                  variant="secondary"
                  disabled={!operationId || action === 'cancel'}
                  onPress={onCancel}
                />
                <Text className="text-center font-sans text-xs text-tertiary-text">
                  {t('pairing.autoContinueHint')}
                </Text>
              </View>
            </ScrollView>
          ) : (
            <ScrollView contentContainerClassName="gap-4 p-6" contentContainerStyle={{ paddingBottom: Math.max(24, insets.bottom + 16) }}>
              <ShieldAlert color={colors['attention-base']} size={32} />
              <Text accessibilityRole="header" className="text-[22px] font-inter-semibold leading-7 text-primary-text">
                {t(copy ? `${copy}.title` : repair ? 'pairing.repairTitle' : uncertain ? 'pairing.unknownTitle' : `pairing.phases.${phase}.title`)}
              </Text>
              <Text className="font-sans text-sm leading-5 text-secondary-text">
                {t(copy ? `${copy}.description` : repair ? 'pairing.repairDescription' : uncertain ? 'pairing.unknownDescription' : `pairing.phases.${phase}.description`)}
              </Text>
              {status?.peerName && (
                <Text className="text-base font-inter-semibold text-primary-text">{status.peerName}</Text>
              )}
              {status?.peerFingerprint && (
                <View className="gap-2 rounded-xl border border-border-subtle p-3">
                  <Text className="text-xs font-inter-medium text-secondary-text">{t('pairing.peerFingerprint')}</Text>
                  <Text selectable className="font-sans font-mono text-xs leading-5 text-primary-text">{status.peerFingerprint}</Text>
                </View>
              )}
              {repair && <Text className="font-sans text-sm leading-5 text-secondary-text">{t('pairing.repairConsequences')}</Text>}
              <Text className="font-sans text-sm leading-5 text-secondary-text">{t('pairing.noFileGrant')}</Text>
              {error && <Text accessibilityRole="alert" className="font-sans text-sm leading-5 text-danger-text">{t(`pairing.errors.${error}`)}</Text>}
              {action && <ActivityIndicator color={colors['text-primary']} accessibilityLabel={t('pairing.working')} />}
              {repair && (
                <>
                  <PairingButton label={t('pairing.pairAgain')} disabled={!canDecide} onPress={() => { if (operationId && generation) onDecide('approve', operationId, generation); }} />
                  <PairingButton label={t('pairing.denyRepair')} variant="secondary" disabled={!canDecide} onPress={() => { if (operationId && generation) onDecide('deny', operationId, generation); }} />
                </>
              )}
              {!repair && status?.recordId && ['pending', 'consumed_pending_ack'].includes(phase) && (
                <PairingButton label={t('pairing.resume')} disabled={!!action || uncertain} onPress={onResume} />
              )}
              {action !== 'remove' && (
                <PairingButton label={t('pairing.refresh')} variant="secondary" disabled={action === 'cancel'} onPress={onRefresh} />
              )}
              {action !== 'remove' && (
                <>
                  <Text className="font-sans text-sm leading-5 text-secondary-text">{t('pairing.cancelConsequences')}</Text>
                  <PairingButton label={t('pairing.cancel')} variant="secondary" disabled={!operationId || action === 'cancel'} onPress={onCancel} />
                </>
              )}
              {canResetLocal && (
                <>
                  <Text className="font-sans text-sm leading-5 text-secondary-text">{t('pairing.resetLocal.consequences')}</Text>
                  <PairingButton label={t('pairing.resetLocal.button')} variant="destructive" onPress={onResetLocal} />
                </>
              )}
              {!operationId && !action && (
                <>
                  <Text className="font-sans text-sm leading-5 text-secondary-text">{t('pairing.leaveConsequences')}</Text>
                  <PairingButton label={t('pairing.leave')} variant="secondary" onPress={onLeave} />
                </>
              )}
            </ScrollView>
          )}
        </View>
      </ModalSurface>
    </Modal>
  );
}
