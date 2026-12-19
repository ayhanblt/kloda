import Svg, { Circle, Path, Rect, Text as SvgText } from 'react-native-svg';
import { useThemeColors } from '../../../shared/theme/theme-provider';

export function IntroIllustration({ step }: { step: 0 | 1 | 2 | 3 }) {
  const c = useThemeColors();
  const halo2 = c['brand-halo-2'];
  const halo1 = c['brand-halo-1'];
  const brand = c['brand-base'];
  const onBrand = c['on-brand'];
  const s1 = c['surface-1'];
  const s2 = c['surface-2'];
  const border = c['border-subtle'];
  const borderStrong = c['border-strong'];
  const body = c['illus-body'];
  const screen = c['illus-screen'];
  const line = c['illus-line'];
  const tp = c['text-primary'];
  const ts = c['text-secondary'];
  const tt = c['text-tertiary'];

  if (step === 0) {
    return (
      <Svg width="100%" height="100%" viewBox="0 0 260 220" fill="none" accessible={false}>
        <Path d="M0 154 Q65 126 130 152 T260 144 L260 220 L0 220 Z" fill={halo2} />
        <Path d="M0 176 Q75 152 150 178 T260 168 L260 220 L0 220 Z" fill={halo1} />
        <Circle cx="130" cy="108" r="72" stroke={brand} strokeOpacity={0.18} strokeWidth={1.5} strokeDasharray="4 6" />
        <Circle cx="130" cy="108" r="54" stroke={brand} strokeOpacity={0.28} strokeWidth={1.5} />
        <Rect x="92" y="34" width="76" height="148" rx="18" fill={body} stroke={borderStrong} strokeWidth={2} />
        <Rect x="116" y="42" width="28" height="4" rx="2" fill={line} fillOpacity={0.6} />
        <Rect x="100" y="54" width="60" height="106" rx="10" fill={screen} />
        <Rect x="106" y="62" width="22" height="22" rx="5" fill={c['illus-photo-1']} />
        <Rect x="132" y="62" width="22" height="22" rx="5" fill={c['illus-photo-2']} />
        <Rect x="106" y="88" width="48" height="30" rx="6" fill={c['illus-photo-3']} />
        <Circle cx="130" cy="116" r="24" fill={s1} stroke={borderStrong} strokeWidth={1.5} />
        <Circle
          cx="130"
          cy="116"
          r="12"
          stroke={brand}
          strokeWidth={3.5}
          strokeLinecap="round"
          strokeDasharray="56 20"
          transform="rotate(-90 130 116)"
        />
        <Circle cx="130" cy="116" r="3" fill={brand} />
        <Rect x="164" y="64" width="40" height="40" rx="12" fill={s1} stroke={border} strokeWidth={1.5} />
        <Rect x="177" y="82" width="14" height="11" rx="2.5" stroke={brand} strokeWidth={1.8} />
        <Path d="M180 82v-3a4 4 0 0 1 8 0v3" stroke={brand} strokeWidth={1.8} strokeLinecap="round" />
        <Rect x="52" y="106" width="32" height="32" rx="9" fill={c['illus-photo-4']} stroke={s1} strokeWidth={2} />
        <Circle cx="63" cy="117" r="3" fill={brand} fillOpacity={0.85} />
        <Path d="M56 132l8-9 6 6 5-4 5 7" stroke={tp} strokeOpacity={0.7} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
      </Svg>
    );
  }

  if (step === 1) {
    return (
      <Svg width="100%" height="100%" viewBox="0 0 260 220" fill="none" accessible={false}>
        <Path d="M0 162 Q65 138 130 160 T260 154 L260 220 L0 220 Z" fill={halo2} />
        <Path d="M0 182 Q70 164 140 184 T260 176 L260 220 L0 220 Z" fill={halo1} />
        <Rect x="44" y="28" width="80" height="72" rx="14" fill={s1} stroke={brand} strokeWidth={2} />
        <Rect x="50" y="34" width="68" height="42" rx="9" fill={c['illus-photo-1']} />
        <Circle cx="61" cy="45" r="5" fill={brand} />
        <Path d="M56 45l3 3 6-6" stroke={onBrand} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
        <Rect x="52" y="83" width="34" height="5" rx="2.5" fill={tp} fillOpacity={0.75} />
        <Rect x="52" y="91" width="20" height="4" rx="2" fill={tt} fillOpacity={0.7} />
        <Rect x="136" y="28" width="80" height="72" rx="14" fill={s1} stroke={borderStrong} strokeWidth={1.5} />
        <Rect x="142" y="34" width="68" height="42" rx="9" fill={c['illus-photo-2']} />
        <Circle cx="198" cy="45" r="7" fill="#000000" fillOpacity={0.45} />
        <Path d="M195 48l6-6M198 42h3v3M198 48h-3v-3" stroke="#FFFFFF" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round" />
        <Rect x="144" y="83" width="40" height="5" rx="2.5" fill={tp} fillOpacity={0.65} />
        <Rect x="144" y="91" width="24" height="4" rx="2" fill={tt} fillOpacity={0.7} />
        <Rect x="44" y="116" width="172" height="34" rx="11" fill={s1} stroke={borderStrong} strokeWidth={1.5} />
        <Rect x="54" y="124" width="18" height="18" rx="5" fill={brand} />
        <Path d="M59 133l3 3 6-6" stroke={onBrand} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
        <Rect x="82" y="126" width="66" height="5" rx="2.5" fill={tp} fillOpacity={0.75} />
        <Rect x="82" y="134" width="38" height="4" rx="2" fill={tt} fillOpacity={0.7} />
        <Rect x="44" y="158" width="172" height="34" rx="11" fill={s2} stroke={border} strokeWidth={1.5} strokeDasharray="4 3" />
        <Rect x="54" y="166" width="18" height="18" rx="5" fill="none" stroke={borderStrong} strokeWidth={1.8} />
        <Rect x="82" y="168" width="52" height="5" rx="2.5" fill={tt} fillOpacity={0.7} />
        <Rect x="82" y="176" width="44" height="4" rx="2" fill={tt} fillOpacity={0.45} />
      </Svg>
    );
  }

  if (step === 2) {
    return (
      <Svg width="100%" height="100%" viewBox="0 0 260 220" fill="none" accessible={false}>
        <Path d="M0 160 Q70 132 135 158 T260 150 L260 220 L0 220 Z" fill={halo2} />
        <Path d="M0 180 Q75 158 148 182 T260 174 L260 220 L0 220 Z" fill={halo1} />
        <Path d="M92 108 H134" stroke={brand} strokeWidth={2} strokeDasharray="4 4" strokeLinecap="round" />
        <Circle cx="113" cy="108" r="10" fill={s1} stroke={brand} strokeWidth={1.5} />
        <Path d="M110 108l2 2 4-4" stroke={brand} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
        <Rect x="34" y="54" width="58" height="110" rx="14" fill={body} stroke={borderStrong} strokeWidth={2} />
        <Rect x="42" y="68" width="42" height="72" rx="7" fill={screen} />
        <Rect x="52" y="92" width="22" height="22" rx="3" fill={s1} stroke={brand} strokeWidth={1.4} />
        <Rect x="55" y="95" width="6" height="6" rx="1" fill={brand} />
        <Rect x="65" y="95" width="6" height="6" rx="1" fill={brand} />
        <Rect x="55" y="105" width="6" height="6" rx="1" fill={brand} />
        <Rect x="66" y="106" width="5" height="5" rx="1" fill={ts} />
        <Rect x="134" y="62" width="96" height="68" rx="10" fill={body} stroke={borderStrong} strokeWidth={2} />
        <Rect x="142" y="70" width="80" height="52" rx="6" fill={screen} />
        <Path d="M168 130 h28 l4 12 h-36 z" fill={borderStrong} />
        <Rect x="156" y="142" width="52" height="4" rx="2" fill={borderStrong} />
        <Rect x="152" y="82" width="26" height="18" rx="4" fill={c['illus-photo-3']} />
        <Rect x="184" y="82" width="26" height="18" rx="4" fill={c['illus-photo-5']} />
        <Rect x="152" y="106" width="58" height="6" rx="3" fill={brand} fillOpacity={0.7} />
        <Rect x="146" y="24" width="32" height="24" rx="8" fill={s1} stroke={borderStrong} strokeWidth={1.4} />
        <Path d="M155 39h14a3.5 3.5 0 0 0 0-7 5 5 0 0 0-9.6-1.2A3.5 3.5 0 0 0 155 39z" stroke={brand} strokeWidth={1.4} strokeLinejoin="round" />
        <Rect x="186" y="24" width="32" height="24" rx="8" fill={s1} stroke={borderStrong} strokeWidth={1.4} />
        <Rect x="194" y="30" width="16" height="5" rx="1.5" stroke={ts} strokeWidth={1.3} />
        <Rect x="194" y="38" width="16" height="5" rx="1.5" stroke={ts} strokeWidth={1.3} />
      </Svg>
    );
  }

  return (
    <Svg width="100%" height="100%" viewBox="0 0 260 220" fill="none" accessible={false}>
      <Path d="M0 158 Q65 130 132 156 T260 148 L260 220 L0 220 Z" fill={halo2} />
      <Path d="M0 178 Q72 156 144 180 T260 172 L260 220 L0 220 Z" fill={halo1} />
      <Circle cx="130" cy="96" r="56" stroke={borderStrong} strokeWidth={2} strokeDasharray="6 6" />
      <Circle
        cx="130"
        cy="96"
        r="42"
        fill={s1}
        stroke={brand}
        strokeWidth={3}
        strokeLinecap="round"
        strokeDasharray="198 66"
        transform="rotate(-90 130 96)"
      />
      <Path d="M114 96l10 10 22-22" stroke={brand} strokeWidth={4.5} strokeLinecap="round" strokeLinejoin="round" />
      <Rect x="46" y="156" width="168" height="40" rx="12" fill={s1} stroke={borderStrong} strokeWidth={1.5} />
      <Rect x="58" y="167" width="18" height="18" rx="5" fill={c['illus-photo-6']} />
      <Rect x="86" y="168" width="96" height="5" rx="2.5" fill={tp} fillOpacity={0.8} />
      <Rect x="86" y="177" width="64" height="4" rx="2" fill={brand} fillOpacity={0.85} />
      <Rect x="164" y="42" width="44" height="22" rx="11" fill={brand} />
      <SvgText x="186" y="57" textAnchor="middle" fill={onBrand} fontSize="12" fontWeight="600">
        OK
      </SvgText>
    </Svg>
  );
}
