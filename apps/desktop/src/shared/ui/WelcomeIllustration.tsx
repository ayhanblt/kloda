/** Vector hero: phone → animated sync ring → computer/NAS/cloud (no wave backdrop). Decorative. */
export function WelcomeIllustration({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 358 200" fill="none" className={className} aria-hidden>
      {/* outer orbit */}
      <circle cx="179" cy="100" r="88" stroke="var(--illus-line)" strokeWidth="1" strokeDasharray="1 5" strokeLinecap="round" />

      {/* ripple rings */}
      <circle cx="179" cy="100" r="32" stroke="var(--brand-line)" strokeWidth="1.25" className="welcome-ripple" />
      <circle cx="179" cy="100" r="32" stroke="var(--brand-line)" strokeWidth="1.25" className="welcome-ripple welcome-ripple-delay" />

      {/* curved data paths */}
      <path d="M98 100 Q121 76 145 100" stroke="var(--illus-line)" strokeWidth="1.5" strokeDasharray="1 6" />
      <path d="M213 100 Q233 76 252 96" stroke="var(--illus-line)" strokeWidth="1.5" strokeDasharray="1 6" />

      {/* phone */}
      <g>
        <rect x="40" y="52" width="54" height="96" rx="11" fill="var(--illus-body)" stroke="var(--illus-line)" strokeWidth="1.5" />
        <rect x="45" y="60" width="44" height="80" rx="6" fill="var(--illus-screen)" />
        {(['1', '2', '3', '4', '5', '6'] as const).map((n, i) => (
          <rect
            key={n}
            x={49 + (i % 2) * 19}
            y={65 + Math.floor(i / 2) * 24}
            width="17"
            height="21"
            rx="3"
            fill={`var(--illus-photo-${n})`}
            stroke={i >= 4 ? 'var(--brand-base)' : undefined}
            strokeWidth={i >= 4 ? 1.5 : 0}
          />
        ))}
      </g>

      {/* center app ring */}
      <g>
        <circle cx="179" cy="100" r="14" stroke="var(--tile-ring)" strokeWidth="5" opacity="0.25" />
        <circle
          cx="179"
          cy="100"
          r="14"
          stroke="var(--brand-base)"
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray="58 88"
          transform="rotate(-90 179 100)"
        />
        <circle cx="179" cy="100" r="4.5" fill="var(--brand-base)" className="welcome-pulse-dot" />
      </g>

      {/* secondary destinations (NAS / Cloud) */}
      <g transform="translate(282 38) scale(0.68)" opacity="0.55">
        <rect x="6" y="2" width="80" height="54" rx="5" fill="var(--illus-body)" stroke="var(--illus-line)" strokeWidth="1.5" />
      </g>
      <g transform="translate(300 30) scale(0.62)" opacity="0.45">
        <rect x="6" y="2" width="80" height="54" rx="5" fill="var(--illus-body)" stroke="var(--illus-line)" strokeWidth="1.5" />
      </g>

      {/* primary computer / laptop */}
      <g transform="translate(250 56)">
        <rect x="10" y="6" width="76" height="52" rx="5" fill="var(--illus-body)" stroke="var(--illus-line)" strokeWidth="1.5" />
        <rect x="15" y="11" width="66" height="42" rx="2" fill="var(--illus-screen)" />
        <rect x="20" y="16" width="20" height="13" rx="2" fill="var(--illus-photo-2)" />
        <path d="M46 19h22M46 25h14" stroke="var(--illus-line)" strokeWidth="1.5" />
        <rect x="20" y="34" width="11" height="9" rx="1.5" fill="var(--illus-photo-1)" />
        <rect x="34" y="34" width="11" height="9" rx="1.5" fill="var(--illus-photo-3)" />
        <path d="M2 62h92l-5 6H7z" fill="var(--illus-body)" stroke="var(--illus-line)" strokeWidth="1.5" />
      </g>

      {/* traveling dots */}
      {[0, 530, 1060].map((delay) => (
        <circle key={`l-${delay}`} r="3" fill="var(--brand-base)" className="welcome-dot-left" style={{ animationDelay: `${delay}ms` }} />
      ))}
      {[250, 780, 1310].map((delay) => (
        <circle key={`r-${delay}`} r="3" fill="var(--brand-base)" className="welcome-dot-right" style={{ animationDelay: `${delay}ms` }} />
      ))}
    </svg>
  );
}
