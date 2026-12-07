import { useContext, useEffect, useState } from 'react';
import { AlertTriangle, ExternalLink, Mail, X } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, TextInput, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { buildCrashGithubIssueUrl, buildCrashMailtoUrl, type SanitizedCrashReport } from '../lib/crash-report';
import { useThemeColors } from '../theme/theme-provider';
import { Text } from './text';

interface Props {
  report: SanitizedCrashReport | null;
  onDismiss: () => void;
}

export function CrashReportModal({ report, onDismiss }: Props) {
  const colors = useThemeColors();
  const { t } = useTranslation();
  const insets = useContext(SafeAreaInsetsContext) ?? { top: 0, bottom: 0, left: 0, right: 0 };
  const [userNote, setUserNote] = useState('');

  useEffect(() => {
    setUserNote('');
  }, [report]);

  if (!report) return null;

  const openUrl = (url: string) => {
    void Linking.openURL(url).catch(() => undefined);
  };

  return (
    <Modal animationType="fade" statusBarTranslucent transparent visible onRequestClose={onDismiss}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        className="flex-1 justify-center bg-black/75 px-5"
        style={{ paddingTop: Math.max(20, insets.top + 12), paddingBottom: Math.max(20, insets.bottom + 12) }}
      >
        <View className="max-h-[90%] rounded-2xl border border-border-subtle bg-background p-5">
          <View className="flex-row items-center justify-between gap-3">
            <View className="flex-row items-center gap-2.5">
              <AlertTriangle size={22} color={colors['danger-text']} />
              <Text accessibilityRole="header" className="text-lg font-inter-semibold text-primary-text">
                {t('ui.crashReport.title')}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('ui.crashReport.dismiss')}
              onPress={onDismiss}
              className="h-9 w-9 items-center justify-center rounded-full bg-surface-2 active:opacity-75"
            >
              <X size={18} color={colors['text-primary']} />
            </Pressable>
          </View>

          <Text className="mt-2 font-sans text-sm leading-5 text-secondary-text">
            {t('ui.crashReport.description')}
          </Text>
          <Text className="mt-1 font-sans text-xs leading-4 text-tertiary-text">
            {t('ui.crashReport.privacyNote')}
          </Text>

          <ScrollView className="my-3 max-h-40 rounded-xl border border-border-subtle bg-surface-1 p-3">
            <Text selectable className="font-mono text-xs leading-4 text-primary-text">
              {report.body}
            </Text>
          </ScrollView>

          <View className="mb-3 gap-1.5">
            <Text className="text-xs font-inter-medium text-secondary-text">
              {t('ui.crashReport.noteLabel')}
            </Text>
            <TextInput
              accessibilityLabel={t('ui.crashReport.noteLabel')}
              className="min-h-[72px] max-h-28 rounded-xl border border-border-subtle bg-surface-1 px-3 py-2 font-sans text-sm text-primary-text"
              maxLength={1000}
              multiline
              onChangeText={setUserNote}
              placeholder={t('ui.crashReport.notePlaceholder')}
              placeholderTextColor={colors['text-tertiary']}
              textAlignVertical="top"
              value={userNote}
            />
          </View>

          <View className="gap-2.5">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('ui.crashReport.sendEmail')}
              onPress={() => openUrl(buildCrashMailtoUrl(report, userNote))}
              className="min-h-[48px] flex-row items-center justify-center gap-2 rounded-xl bg-button-brand px-4 py-3 active:opacity-85"
            >
              <Mail size={18} color={colors['on-brand']} />
              <Text className="text-sm font-inter-semibold text-on-brand">{t('ui.crashReport.sendEmail')}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('ui.crashReport.openGithub')}
              onPress={() => openUrl(buildCrashGithubIssueUrl(report, userNote))}
              className="min-h-[48px] flex-row items-center justify-center gap-2 rounded-xl border border-border-strong bg-surface-2 px-4 py-3 active:opacity-80"
            >
              <ExternalLink size={18} color={colors['text-primary']} />
              <Text className="text-sm font-inter-medium text-primary-text">{t('ui.crashReport.openGithub')}</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
