import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, View } from 'react-native';
import type { TransferJob } from '../../../shared/api/file-transfer';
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
}: {
  jobs: TransferJob[];
  working: boolean;
  queueRunning: boolean;
  canShowJobError: (code: string | undefined) => boolean;
  onRebackup: (job: TransferJob) => void;
}) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  if (jobs.length === 0) return null;
  const visible = expanded ? jobs : jobs.slice(0, COMPACT_LIMIT);

  return (
    <RichCard className="overflow-hidden p-0">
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
                onPress={() => Alert.alert(t('transfer.rebackup'), t('transfer.rebackupConfirm'), [
                  { text: t('pairing.cancel'), style: 'cancel' },
                  { text: t('transfer.rebackup'), onPress: () => onRebackup(job) },
                ], { cancelable: true })}
              />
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
    </RichCard>
  );
}
