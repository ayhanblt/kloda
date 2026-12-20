import { ExternalLink, Laptop, Share2 } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { Linking, Pressable, Share, View } from 'react-native';

import { LEGAL_URLS } from '../config/legal';
import { useThemeColors } from '../theme/theme-provider';
import { IconTile, RichCard } from './rich';
import { Text } from './text';

export function DesktopDownloadCard() {
  const colors = useThemeColors();
  const { t } = useTranslation();

  const handleShare = () => {
    void Share.share({
      message: t('desktopDownload.shareMessage', { url: LEGAL_URLS.download }),
      url: LEGAL_URLS.download,
    }).catch(() => undefined);
  };

  const handleOpen = () => {
    void Linking.openURL(LEGAL_URLS.download).catch(() => undefined);
  };

  return (
    <RichCard className="gap-3 p-4">
      <View className="flex-row items-center gap-3">
        <IconTile tone="brand">
          <Laptop color={colors['brand-text']} size={20} />
        </IconTile>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-sm font-inter-semibold text-primary-text">
            {t('desktopDownload.title')}
          </Text>
          <Text className="font-sans text-xs leading-5 text-secondary-text">
            {t('desktopDownload.body')}
          </Text>
        </View>
      </View>

      <View className="flex-row gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('desktopDownload.share')}
          onPress={handleShare}
          className="min-h-10 flex-1 flex-row items-center justify-center gap-2 rounded-full border border-border-strong bg-surface-2 px-3 py-2 active:opacity-80"
        >
          <Share2 color={colors['text-primary']} size={15} />
          <Text className="text-xs font-inter-semibold text-primary-text">
            {t('desktopDownload.share')}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('desktopDownload.open')}
          onPress={handleOpen}
          className="min-h-10 flex-1 flex-row items-center justify-center gap-2 rounded-full border border-border-subtle bg-surface-1 px-3 py-2 active:opacity-80"
        >
          <ExternalLink color={colors['brand-text']} size={15} />
          <Text className="text-xs font-inter-semibold text-brand-text">
            {t('desktopDownload.open')}
          </Text>
        </Pressable>
      </View>
    </RichCard>
  );
}
