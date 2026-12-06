import { useEffect, useRef } from 'react';
import { Pressable, ScrollView, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { Text } from './text';

const ITEM_HEIGHT = 40;
const VISIBLE_ITEMS = 3;
const PICKER_HEIGHT = ITEM_HEIGHT * VISIBLE_ITEMS;
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

function parseTime(value: string): [number, number] {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return [2, 0];
  const h = Math.min(23, Math.max(0, Number(match[1])));
  const m = Math.min(59, Math.max(0, Number(match[2])));
  return [h, m];
}

function WheelColumn({
  items,
  selectedIndex,
  onSelect,
  accessibilityLabel,
}: {
  items: readonly string[];
  selectedIndex: number;
  onSelect: (index: number) => void;
  accessibilityLabel: string;
}) {
  const scrollRef = useRef<ScrollView>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ y: selectedIndex * ITEM_HEIGHT, animated: false });
  }, [selectedIndex]);

  const handleMomentumEnd = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offset = event.nativeEvent.contentOffset.y;
    const index = Math.min(items.length - 1, Math.max(0, Math.round(offset / ITEM_HEIGHT)));
    if (index !== selectedIndex) onSelect(index);
  };

  return (
    <View className="relative h-[120px] flex-1 overflow-hidden">
      <View
        pointerEvents="none"
        className="absolute left-1 right-1 top-[40px] h-[40px] rounded-xl border border-border-subtle bg-surface-2"
      />
      <ScrollView
        ref={scrollRef}
        accessibilityLabel={accessibilityLabel}
        decelerationRate="fast"
        nestedScrollEnabled
        onMomentumScrollEnd={handleMomentumEnd}
        showsVerticalScrollIndicator={false}
        snapToInterval={ITEM_HEIGHT}
        contentContainerStyle={{ paddingVertical: ITEM_HEIGHT }}
      >
        {items.map((item, index) => {
          const active = index === selectedIndex;
          return (
            <Pressable
              key={item}
              accessibilityRole="button"
              accessibilityLabel={`${accessibilityLabel} ${item}`}
              accessibilityState={{ selected: active }}
              onPress={() => {
                onSelect(index);
                scrollRef.current?.scrollTo({ y: index * ITEM_HEIGHT, animated: true });
              }}
              style={{ height: ITEM_HEIGHT }}
              className="items-center justify-center"
            >
              <Text className={active ? 'text-lg font-inter-semibold text-primary-text tabular-nums' : 'text-base font-sans text-tertiary-text tabular-nums'}>
                {item}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}

export function WheelTimePicker({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (next: string) => void;
  label: string;
}) {
  const [hour, minute] = parseTime(value);

  const update = (nextHour: number, nextMinute: number) => {
    onChange(`${String(nextHour).padStart(2, '0')}:${String(nextMinute).padStart(2, '0')}`);
  };

  return (
    <View accessibilityLabel={label} style={{ height: PICKER_HEIGHT }} className="flex-row items-center gap-2 rounded-2xl border border-border-subtle bg-background px-3">
      <WheelColumn
        items={HOURS}
        selectedIndex={hour}
        onSelect={(h) => update(h, minute)}
        accessibilityLabel={`${label} hour`}
      />
      <Text className="text-lg font-inter-semibold text-primary-text">:</Text>
      <WheelColumn
        items={MINUTES}
        selectedIndex={minute}
        onSelect={(m) => update(hour, m)}
        accessibilityLabel={`${label} minute`}
      />
    </View>
  );
}
