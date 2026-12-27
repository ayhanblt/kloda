import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';
import { ConfirmModal, type ConfirmModalProps } from '../../../shared/ui/confirm-modal';
import type { FileJob } from '../../../shared/api/file-transfer';
import { PairingButton } from '../../../features/pairing/ui/pairing-button';
import { formatBytes } from '../../../shared/lib/format-bytes';
import { ByteProgress } from '../../../shared/ui/byte-progress';
import { RichCard } from '../../../shared/ui/rich';
import { Text } from '../../../shared/ui/text';

const COMPACT_LIMIT = 10;

export function CompactJobsCard({
  jobs,
  working,
  queueRunning,
  canShowJobError,
  onRebackup,
  onSkipBlocked,
  onRetryBlocked,
}: {
  jobs: FileJob[];
  working: boolean;
  queueRunning: boolean;
  canShowJobError: (code: string | undefined) => boolean;
  onRebackup: (job: FileJob) => void;
  onSkipBlocked?: (job: FileJob) => void;
  onRetryBlocked?: (job: FileJob) => void;
}) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [confirmState, setConfirmState] = useState<Omit<ConfirmModalProps, 'visible' | 'onClose'> | null>(null);
  if (jobs.length === 0) return null;
  const visible = expanded ? jobs : jobs.slice(0, COMPACT_LIMIT);
  const blockedCount = Platform.OS === 'android' ? jobs.filter((job) => job.state === 'blocked').length : 0;

  return (
    <RichCard className="overflow-hidden p-0">
      {blockedCount > 0 && (
        <View className="border-b border-border-subtle bg-surface-2 px-3.5 py-2.5">
          <Text accessibilityLiveRegion="polite" className="font-sans text-xs leading-4 text-attention-text">
            {t('transfer.blockedBanner', { count: blockedCount })}
          </Text>
        </View>
      )}
      {visible.map((job, index) => {
        const percent = job.totalBytes !== undefined && BigInt(job.totalBytes) > 0n
          ? Number(BigInt(job.acknowledgedBytes) * 100n / BigInt(job.totalBytes))
          : 0;
        const showBar = job.totalBytes !== undefined && BigInt(job.totalBytes) > 0n && job.state !== 'completed';
        return (
          <View key={job.id} className={`gap-1.5 px-3.5 py-2.5 ${index > 0 ? 'border-t border-border-subtle' : ''}`}>
            <View className="flex-row items-center justify-between gap-2">
              <Text numberOfLines={1} className="flex-1 font-inter-medium text-sm text-primary-text">
                {job.name}
              </Text>
              <Text className="shrink-0 font-sans text-xs text-secondary-text">{t(`transfer.states.${job.state}`)}</Text>
            </View>
            <Text className="font-sans text-xs text-secondary-text">
              {t('transfer.bytes', {
                acknowledged: formatBytes(job.acknowledgedBytes, i18n.language),
                total: job.totalBytes !== undefined ? formatBytes(job.totalBytes, i18n.language) : t('transfer.unknownBytes'),
              })}
            </Text>
            {showBar && <ByteProgress label={job.name} percent={percent} />}
            {job.state === 'owner_deleted' && (
              <PairingButton
                size="sm"
                label={t('transfer.rebackup')}
                variant="secondary"
                disabled={working || queueRunning}
                onPress={() => setConfirmState({
                  tone: 'attention',
                  title: t('transfer.rebackup'),
                  description: t('transfer.rebackupConfirm'),
                  actions: [
                    { label: t('transfer.rebackup'), variant: 'primary', onPress: () => { setConfirmState(null); onRebackup(job); } },
                    { label: t('pairing.cancel'), variant: 'secondary', onPress: () => setConfirmState(null) },
                  ],
                })}
              />
            )}
            {job.state === 'blocked' && Platform.OS === 'android' && (
              <View className="flex-row gap-2 pt-0.5">
                <View className="flex-1">
                  <PairingButton
                    size="sm"
                    variant="secondary"
                    label={t('transfer.retryBlocked')}
                    disabled={working || queueRunning}
                    onPress={() => onRetryBlocked?.(job)}
                  />
                </View>
                <View className="flex-1">
                  <PairingButton
                    size="sm"
                    variant="tertiary"
                    label={t('transfer.skipBlocked')}
                    disabled={working || queueRunning}
                    onPress={() => setConfirmState({
                      tone: 'attention',
                      title: t('transfer.skipBlockedConfirmTitle'),
                      description: t('transfer.skipBlockedConfirmBody'),
                      actions: [
                        { label: t('transfer.skipBlocked'), variant: 'destructive', onPress: () => { setConfirmState(null); onSkipBlocked?.(job); } },
                        { label: t('pairing.cancel'), variant: 'secondary', onPress: () => setConfirmState(null) },
                      ],
                    })}
                  />
                </View>
              </View>
            )}
            {canShowJobError(job.errorCode) && job.errorCode && (
              <Text accessibilityRole="alert" className="font-sans text-xs leading-4 text-danger-text">
                {t(`transfer.errors.${job.errorCode}`, { defaultValue: t('transfer.errors.outcome_unknown') })}
              </Text>
            )}
          </View>
        );
      })}
      {jobs.length > COMPACT_LIMIT && (
        <View className="border-t border-border-subtle px-3.5 py-2">
          <PairingButton
            size="sm"
            variant="tertiary"
            label={t(expanded ? 'transfer.showLess' : 'transfer.showAll', { count: jobs.length })}
            onPress={() => setExpanded((current) => !current)}
          />
        </View>
      )}
      <ConfirmModal
        visible={confirmState !== null}
        title={confirmState?.title ?? ''}
        description={confirmState?.description ?? ''}
        tone={confirmState?.tone}
        actions={confirmState?.actions ?? []}
        onClose={() => setConfirmState(null)}
      />
    </RichCard>
  );
}
