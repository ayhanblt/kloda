import { useEffect, useState } from 'react';
import { destinationProviders, type DestinationProviderId } from '@kloda/sync-core';
import { useTranslation } from 'react-i18next';
import { Monitor, Plus } from 'lucide-react-native';
import { Linking, Pressable, Share, View } from 'react-native';
import { Text } from '../../../shared/ui/text';
import { LEGAL_URLS } from '../../../shared/config/legal';
import { pairing } from '../../../shared/api/pairing';
import type { NavigateMobile } from '../../../shared/model/mobile-navigation';
import type { MobileStorageForm } from '../../../shared/api/webdav';
import { ListRow, RichCard, SectionLabel } from '../../../shared/ui/rich';
import { ProviderIcon } from '../../../shared/ui/provider-icon';
import { MobileSurface } from '../../../widgets/mobile-surface/ui';
import { useSmbBackup } from '../../../features/backup-setup/model/use-smb-backup';
import { useSftpBackup } from '../../../features/backup-setup/model/use-sftp-backup';
import { useS3Backup } from '../../../features/backup-setup/model/use-s3-backup';
import { useFtpsBackup } from '../../../features/backup-setup/model/use-ftps-backup';
import { useThemeColors } from '../../../shared/theme/theme-provider';
import { useCloudDestinations } from '../../../features/cloud-destination/model/use-cloud-destinations';
import { hiddenProviders, type CloudProvider } from '../../../shared/api/cloud-destinations';
import { CloudDestinationList } from './cloud-destination-list';

const hiddenIds: ReadonlySet<string> = new Set(hiddenProviders);

export function ConnectionsPage({ adding, navigate, onBack, openProvider, openBackups, saved }: { adding: boolean; navigate: NavigateMobile; onBack?: () => void; openProvider: (id: DestinationProviderId) => void; openBackups: (targetId: string, provider: CloudProvider) => void; saved: Omit<MobileStorageForm,'password'> | null }) {
  const colors = useThemeColors();
  const { t } = useTranslation();
  const smb = useSmbBackup().status;
  const sftp = useSftpBackup().status;
  const cloud = useCloudDestinations();
  const ftps = useFtpsBackup().status;
  const amazon = useS3Backup('amazon-s3').status;
  const compatible = useS3Backup('s3-compatible').status;
  const [pcPaired, setPcPaired] = useState(false);
  const [pcName, setPcName] = useState<string | undefined>();

  useEffect(() => {
    let mounted = true;
    const read = pairing.status;
    if (typeof read !== 'function') return;
    void read().then((status) => {
      if (!mounted) return;
      setPcPaired(status?.phase === 'complete');
      setPcName(status?.peerName);
    }).catch(() => undefined);
    return () => { mounted = false; };
  }, []);

  const handleShareDesktop = () => {
    void Share.share({
      message: t('desktopDownload.shareMessage', { url: LEGAL_URLS.download }),
      url: LEGAL_URLS.download,
    }).catch(() => undefined);
  };

  const handleOpenDesktop = () => {
    void Linking.openURL(LEGAL_URLS.download).catch(() => undefined);
  };

  const hasConfiguredTarget = Boolean(
    pcPaired
    || saved
    || smb?.configured
    || sftp?.configured
    || ftps?.configured
    || amazon?.configured
    || compatible?.configured
    || (cloud.destinations?.length ?? 0) > 0,
  );

  const footer = !adding ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('ui.conn.add')}
      onPress={() => navigate('add-connection')}
      className={`min-h-[48px] w-full flex-row items-center justify-center gap-2 rounded-2xl px-5 py-3 active:opacity-85 ${
        hasConfiguredTarget ? 'border border-brand/40 bg-surface-2' : 'bg-button-brand'
      }`}
    >
      <Plus size={18} color={hasConfiguredTarget ? colors['brand-text'] : colors['on-brand']} />
      <Text className={`text-sm font-inter-semibold ${hasConfiguredTarget ? 'text-brand-text' : 'text-on-brand'}`}>
        {t('ui.conn.add')}
      </Text>
    </Pressable>
  ) : undefined;

  return (
    <MobileSurface
      title={t(adding ? 'ui.conn.add' : 'ui.conn.title')}
      description={t('ui.conn.subtitle')}
      onBack={onBack ?? (() => navigate(adding ? 'connections' : 'home'))}
      footer={footer}
    >
      {!adding && (
        <>
          <RichCard className="p-1">
            <ListRow
              tone={pcPaired ? 'brand' : 'neutral'}
              icon={<Monitor size={19} color={pcPaired ? colors['brand-text'] : colors['text-primary']} />}
              title={pcPaired && pcName ? pcName : t('ui.conn.computers')}
              subtitle={pcPaired ? t('transfer.transport.lan') : t('ui.pcInspect')}
              onPress={() => navigate('computer')}
            />
            {smb?.configured && (
              <ListRow
                divider
                tone={smb.enabled ? 'brand' : 'neutral'}
                icon={<ProviderIcon provider="smb" size={19} color={smb.enabled ? colors['brand-text'] : colors['text-secondary']} />}
                title={t('ui.providers.smb')}
                subtitle={`${smb.config?.address}/${smb.config?.share} · ${t(smb.enabled ? 'destinations.enabled' : 'destinations.disabled')}`}
                onPress={() => openProvider('smb')}
              />
            )}
            {sftp?.configured && (
              <ListRow
                divider
                tone={sftp.enabled ? 'brand' : 'neutral'}
                icon={<ProviderIcon provider="sftp" size={19} color={sftp.enabled ? colors['brand-text'] : colors['text-secondary']} />}
                title={t('ui.providers.sftp')}
                subtitle={`${sftp.config?.address}:${sftp.config?.port} · ${t(sftp.enabled ? 'destinations.enabled' : 'destinations.disabled')}`}
                onPress={() => openProvider('sftp')}
              />
            )}
            {ftps?.configured && (
              <ListRow
                divider
                tone={ftps.enabled ? 'brand' : 'neutral'}
                icon={<ProviderIcon provider="ftp" size={19} color={ftps.enabled ? colors['brand-text'] : colors['text-secondary']} />}
                title={t('ui.providers.ftp')}
                subtitle={`${ftps.config?.address}:${ftps.config?.port} · ${t(ftps.enabled ? 'destinations.enabled' : 'destinations.disabled')}`}
                onPress={() => openProvider('ftp')}
              />
            )}
            {[amazon, compatible].filter((value) => value?.configured).map((value) => value && (
              <ListRow
                key={value.provider}
                divider
                icon={<ProviderIcon provider={value.provider} size={19} color={colors['text-secondary']} kind="cloud" />}
                title={t(`ui.providers.${value.provider}`)}
                subtitle={`${value.profile?.bucket} · ${t('destinations.s3.saved')}`}
                onPress={() => openProvider(value.provider)}
              />
            ))}
          </RichCard>
          <CloudDestinationList cloud={cloud} navigate={navigate} openBackups={openBackups} saved={saved} />
          {!pcPaired && (
            <View className="flex-row flex-wrap items-center justify-center gap-x-1.5 gap-y-1 px-2 pt-1">
              <Text className="font-sans text-xs text-secondary-text">{t('desktopDownload.inlinePrompt')}</Text>
              <Pressable accessibilityRole="link" onPress={handleOpenDesktop} className="active:opacity-70">
                <Text className="font-inter-semibold text-xs text-brand-text underline">{t('desktopDownload.inlineDownload')}</Text>
              </Pressable>
              <Text className="font-sans text-xs text-tertiary-text">·</Text>
              <Pressable accessibilityRole="button" onPress={handleShareDesktop} className="active:opacity-70">
                <Text className="font-inter-semibold text-xs text-primary-text underline">{t('desktopDownload.inlineShare')}</Text>
              </Pressable>
            </View>
          )}
        </>
      )}
      {adding && (
        <>
          <RichCard className="p-1">
            <ListRow
              icon={<Monitor size={19} color={colors['text-primary']} />}
              title={t('ui.conn.computers')}
              subtitle={t('ui.pcInspect')}
              onPress={() => navigate('computer')}
            />
          </RichCard>
          {(['protocol', 'cloud'] as const).map((kind) => (
            <View key={kind}>
              <SectionLabel title={t(kind === 'cloud' ? 'ui.conn.clouds' : 'ui.conn.protocols')} />
              <RichCard className="p-1">
                {destinationProviders
                  .filter((p) => p.kind === kind && !hiddenIds.has(p.id))
                  .map((p, index) => (
                    <ListRow
                      key={p.id}
                      divider={index > 0}
                      icon={<ProviderIcon provider={p.id} size={19} color={colors['text-primary']} kind={kind} />}
                      title={t(`ui.providers.${p.id}`)}
                      onPress={() => openProvider(p.id)}
                    />
                  ))}
              </RichCard>
            </View>
          ))}
        </>
      )}
    </MobileSurface>
  );
}
