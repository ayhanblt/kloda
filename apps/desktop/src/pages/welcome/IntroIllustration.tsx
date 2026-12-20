export type IntroStepIndex = 0 | 1 | 2 | 3;

export function IntroIllustration({ step }: { step: IntroStepIndex }) {
  if (step === 0) {
    return (
      <svg className="block h-full w-full overflow-visible" viewBox="0 0 260 220" fill="none" aria-hidden="true">
        <path d="M0 154 Q65 126 130 152 T260 144 L260 260 L0 260 Z" fill="var(--brand-halo-2)" />
        <path d="M0 176 Q75 152 150 178 T260 168 L260 260 L0 260 Z" fill="var(--brand-halo-1)" />
        <circle cx="130" cy="108" r="72" stroke="var(--brand-base)" strokeOpacity={0.18} strokeWidth={1.5} strokeDasharray="4 6" />
        <circle cx="130" cy="108" r="54" stroke="var(--brand-base)" strokeOpacity={0.28} strokeWidth={1.5} />
        <rect x="92" y="34" width="76" height="148" rx="18" fill="var(--illus-body)" stroke="var(--border-strong)" strokeWidth={2} />
        <rect x="116" y="42" width="28" height="4" rx="2" fill="var(--illus-line)" fillOpacity={0.6} />
        <rect x="100" y="54" width="60" height="106" rx="10" fill="var(--illus-screen)" />
        <rect x="106" y="62" width="22" height="22" rx="5" fill="var(--illus-photo-1)" />
        <rect x="132" y="62" width="22" height="22" rx="5" fill="var(--illus-photo-2)" />
        <rect x="106" y="88" width="48" height="30" rx="6" fill="var(--illus-photo-3)" />
        <circle cx="130" cy="116" r="24" fill="var(--surface-1)" stroke="var(--border-strong)" strokeWidth={1.5} />
        <circle
          cx="130"
          cy="116"
          r="12"
          stroke="var(--brand-base)"
          strokeWidth={3.5}
          strokeLinecap="round"
          strokeDasharray="56 20"
          transform="rotate(-90 130 116)"
        />
        <circle cx="130" cy="116" r="3" fill="var(--brand-base)" />
        <rect x="164" y="64" width="40" height="40" rx="12" fill="var(--surface-1)" stroke="var(--border-subtle)" strokeWidth={1.5} />
        <rect x="177" y="82" width="14" height="11" rx="2.5" stroke="var(--brand-base)" strokeWidth={1.8} />
        <path d="M180 82v-3a4 4 0 0 1 8 0v3" stroke="var(--brand-base)" strokeWidth={1.8} strokeLinecap="round" />
        <rect x="52" y="106" width="32" height="32" rx="9" fill="var(--illus-photo-4)" stroke="var(--surface-1)" strokeWidth={2} />
        <circle cx="63" cy="117" r="3" fill="var(--brand-base)" fillOpacity={0.85} />
        <path d="M56 132l8-9 6 6 5-4 5 7" stroke="var(--text-primary)" strokeOpacity={0.7} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }

  if (step === 1) {
    return (
      <svg className="block h-full w-full overflow-visible" viewBox="0 0 260 220" fill="none" aria-hidden="true">
        <path d="M0 162 Q65 138 130 160 T260 154 L260 260 L0 260 Z" fill="var(--brand-halo-2)" />
        <path d="M0 182 Q70 164 140 184 T260 176 L260 260 L0 260 Z" fill="var(--brand-halo-1)" />
        <rect x="44" y="28" width="80" height="72" rx="14" fill="var(--surface-1)" stroke="var(--brand-base)" strokeWidth={2} />
        <rect x="50" y="34" width="68" height="42" rx="9" fill="var(--illus-photo-1)" />
        <circle cx="61" cy="45" r="5" fill="var(--brand-base)" />
        <path d="M56 45l3 3 6-6" stroke="var(--on-brand)" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
        <rect x="52" y="83" width="34" height="5" rx="2.5" fill="var(--text-primary)" fillOpacity={0.75} />
        <rect x="52" y="91" width="20" height="4" rx="2" fill="var(--text-tertiary)" fillOpacity={0.7} />
        <rect x="136" y="28" width="80" height="72" rx="14" fill="var(--surface-1)" stroke="var(--border-strong)" strokeWidth={1.5} />
        <rect x="142" y="34" width="68" height="42" rx="9" fill="var(--illus-photo-2)" />
        <circle cx="198" cy="45" r="7" fill="var(--overlay)" fillOpacity={0.75} />
        <path d="M195 48l6-6M198 42h3v3M198 48h-3v-3" stroke="var(--tile-foreground)" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round" />
        <rect x="144" y="83" width="40" height="5" rx="2.5" fill="var(--text-primary)" fillOpacity={0.65} />
        <rect x="144" y="91" width="24" height="4" rx="2" fill="var(--text-tertiary)" fillOpacity={0.7} />
        <rect x="44" y="116" width="172" height="34" rx="11" fill="var(--surface-1)" stroke="var(--border-strong)" strokeWidth={1.5} />
        <rect x="54" y="124" width="18" height="18" rx="5" fill="var(--brand-base)" />
        <path d="M59 133l3 3 6-6" stroke="var(--on-brand)" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
        <rect x="82" y="126" width="66" height="5" rx="2.5" fill="var(--text-primary)" fillOpacity={0.75} />
        <rect x="82" y="134" width="38" height="4" rx="2" fill="var(--text-tertiary)" fillOpacity={0.7} />
        <rect x="44" y="158" width="172" height="34" rx="11" fill="var(--surface-2)" stroke="var(--border-subtle)" strokeWidth={1.5} strokeDasharray="4 3" />
        <rect x="54" y="166" width="18" height="18" rx="5" fill="none" stroke="var(--border-strong)" strokeWidth={1.8} />
        <rect x="82" y="168" width="52" height="5" rx="2.5" fill="var(--text-tertiary)" fillOpacity={0.7} />
        <rect x="82" y="176" width="44" height="4" rx="2" fill="var(--text-tertiary)" fillOpacity={0.45} />
      </svg>
    );
  }

  if (step === 2) {
    return (
      <svg className="block h-full w-full overflow-visible" viewBox="0 0 260 220" fill="none" aria-hidden="true">
        <path d="M0 160 Q70 132 135 158 T260 150 L260 260 L0 260 Z" fill="var(--brand-halo-2)" />
        <path d="M0 180 Q75 158 148 182 T260 174 L260 260 L0 260 Z" fill="var(--brand-halo-1)" />
        <path d="M92 108 H134" stroke="var(--brand-base)" strokeWidth={2} strokeDasharray="4 4" strokeLinecap="round" />
        <circle cx="113" cy="108" r="10" fill="var(--surface-1)" stroke="var(--brand-base)" strokeWidth={1.5} />
        <path d="M110 108l2 2 4-4" stroke="var(--brand-base)" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
        <rect x="34" y="54" width="58" height="110" rx="14" fill="var(--illus-body)" stroke="var(--border-strong)" strokeWidth={2} />
        <rect x="42" y="68" width="42" height="72" rx="7" fill="var(--illus-screen)" />
        <rect x="52" y="92" width="22" height="22" rx="3" fill="var(--surface-1)" stroke="var(--brand-base)" strokeWidth={1.4} />
        <rect x="55" y="95" width="6" height="6" rx="1" fill="var(--brand-base)" />
        <rect x="65" y="95" width="6" height="6" rx="1" fill="var(--brand-base)" />
        <rect x="55" y="105" width="6" height="6" rx="1" fill="var(--brand-base)" />
        <rect x="66" y="106" width="5" height="5" rx="1" fill="var(--text-secondary)" />
        <rect x="134" y="62" width="96" height="68" rx="10" fill="var(--illus-body)" stroke="var(--border-strong)" strokeWidth={2} />
        <rect x="142" y="70" width="80" height="52" rx="6" fill="var(--illus-screen)" />
        <path d="M168 130 h28 l4 12 h-36 z" fill="var(--border-strong)" />
        <rect x="156" y="142" width="52" height="4" rx="2" fill="var(--border-strong)" />
        <rect x="152" y="82" width="26" height="18" rx="4" fill="var(--illus-photo-3)" />
        <rect x="184" y="82" width="26" height="18" rx="4" fill="var(--illus-photo-5)" />
        <rect x="152" y="106" width="58" height="6" rx="3" fill="var(--brand-base)" fillOpacity={0.7} />
        <rect x="146" y="24" width="32" height="24" rx="8" fill="var(--surface-1)" stroke="var(--border-strong)" strokeWidth={1.4} />
        <path d="M155 39h14a3.5 3.5 0 0 0 0-7 5 5 0 0 0-9.6-1.2A3.5 3.5 0 0 0 155 39z" stroke="var(--brand-base)" strokeWidth={1.4} strokeLinejoin="round" />
        <rect x="186" y="24" width="32" height="24" rx="8" fill="var(--surface-1)" stroke="var(--border-strong)" strokeWidth={1.4} />
        <rect x="194" y="30" width="16" height="5" rx="1.5" stroke="var(--text-secondary)" strokeWidth={1.3} />
        <rect x="194" y="38" width="16" height="5" rx="1.5" stroke="var(--text-secondary)" strokeWidth={1.3} />
      </svg>
    );
  }

  return (
    <svg className="block h-full w-full overflow-visible" viewBox="0 0 260 220" fill="none" aria-hidden="true">
      <path d="M0 158 Q65 130 132 156 T260 148 L260 260 L0 260 Z" fill="var(--brand-halo-2)" />
      <path d="M0 178 Q72 156 144 180 T260 172 L260 260 L0 260 Z" fill="var(--brand-halo-1)" />
      <circle cx="130" cy="96" r="56" stroke="var(--border-strong)" strokeWidth={2} strokeDasharray="6 6" />
      <circle
        cx="130"
        cy="96"
        r="42"
        fill="var(--surface-1)"
        stroke="var(--brand-base)"
        strokeWidth={3}
        strokeLinecap="round"
        strokeDasharray="198 66"
        transform="rotate(-90 130 96)"
      />
      <path d="M114 96l10 10 22-22" stroke="var(--brand-base)" strokeWidth={4.5} strokeLinecap="round" strokeLinejoin="round" />
      <rect x="46" y="156" width="168" height="40" rx="12" fill="var(--surface-1)" stroke="var(--border-strong)" strokeWidth={1.5} />
      <rect x="58" y="167" width="18" height="18" rx="5" fill="var(--illus-photo-6)" />
      <rect x="86" y="168" width="96" height="5" rx="2.5" fill="var(--text-primary)" fillOpacity={0.8} />
      <rect x="86" y="177" width="64" height="4" rx="2" fill="var(--brand-base)" fillOpacity={0.85} />
      <rect x="164" y="42" width="44" height="22" rx="11" fill="var(--brand-base)" />
      <text x="186" y="57" textAnchor="middle" fill="var(--on-brand)" fontSize="12" fontWeight="600">
        OK
      </text>
    </svg>
  );
}
