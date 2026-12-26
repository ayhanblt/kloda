import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react-native';
import { Modal, Pressable, StyleSheet, View, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import { useThemeColors } from '../theme/theme-provider';
import { Text } from './text';

const styles = StyleSheet.create({
  popoverShadow: {
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.32,
    shadowRadius: 18,
    elevation: 10,
  },
});

export function FieldLabel({ label, optional, info }: { label: string; optional?: boolean; info?: string }) {
  const { t } = useTranslation();
  const colors = useThemeColors();
  const { height: screenHeight } = useWindowDimensions();
  const triggerRef = useRef<View | null>(null);
  const [open, setOpen] = useState(false);
  const [top, setTop] = useState<number>(180);

  const computeTop = (anchorY: number, anchorHeight: number) => {
    const below = anchorY + anchorHeight + 8;
    return anchorY > screenHeight - 190 ? Math.max(48, anchorY - 108) : below;
  };

  const handleOpen = (event: GestureResponderEvent) => {
    const pageY = event?.nativeEvent?.pageY;
    if (typeof pageY === 'number' && Number.isFinite(pageY) && pageY > 0) {
      setTop(computeTop(pageY, 14));
    }
    setOpen(true);
    triggerRef.current?.measureInWindow?.((_x, y, _width, height) => {
      if (typeof y === 'number' && Number.isFinite(y) && y > 0) {
        setTop(computeTop(y, typeof height === 'number' && height > 0 ? height : 20));
      }
    });
  };

  return (
    <View className="flex-row flex-wrap items-center gap-1.5">
      <Text className="text-sm font-inter-medium text-primary-text">{label}</Text>
      {optional && (
        <View className="rounded bg-surface-2 px-1.5 py-0.5">
          <Text className="font-sans text-xs text-tertiary-text">{t('ui.common.optional')}</Text>
        </View>
      )}
      {info && (
        <View ref={triggerRef} collapsable={false}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('ui.common.fieldInfo', { label })}
            hitSlop={8}
            onPress={handleOpen}
            className={`h-5 w-5 items-center justify-center rounded-full border ${open ? 'border-brand-line bg-brand-subtle' : 'border-border-strong bg-surface-2'}`}
          >
            <Info size={12} color={open ? colors['brand-text'] : colors['text-secondary']} />
          </Pressable>
        </View>
      )}
      {info && open && (
        <Modal
          visible={open}
          transparent
          animationType="fade"
          onRequestClose={() => setOpen(false)}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('ui.common.back')}
            className="flex-1 bg-black/25"
            onPress={() => setOpen(false)}
          >
            <Pressable
              testID="field-info-popover"
              onPress={() => setOpen(false)}
              style={[styles.popoverShadow, { position: 'absolute', left: 16, right: 16, top }]}
              className="rounded-xl border border-brand-line bg-surface-2 px-3.5 py-2.5"
            >
              <Text className="mb-1 text-xs font-inter-semibold text-brand-text">{label}</Text>
              <Text className="font-sans text-xs leading-5 text-primary-text">{info}</Text>
            </Pressable>
          </Pressable>
        </Modal>
      )}
    </View>
  );
}
