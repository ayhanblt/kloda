import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Clock, QrCode, X } from 'lucide-react';
import QRCode from 'qrcode';

function isFinder(x: number, y: number, n: number) {
  return (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
}

export function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function Finder({ x, y }: { x: number; y: number }) {
  return (
    <g>
      <rect x={x} y={y} width={7} height={7} fill="#000000" />
      <rect x={x + 1} y={y + 1} width={5} height={5} fill="#ffffff" />
      <rect x={x + 2} y={y + 2} width={3} height={3} fill="#000000" />
    </g>
  );
}

function QrSvg({
  n,
  cells,
  alt,
  className,
}: {
  n: number;
  cells: [number, number][];
  alt: string;
  className: string;
}) {
  const frameSpan = n * 0.2;
  const frameOffset = (n - frameSpan) / 2;
  const logoSpan = frameSpan * 0.82;
  const logoOffset = (n - logoSpan) / 2;
  const scale = logoSpan / 120;

  return (
    <svg
      aria-label={alt}
      className={className}
      role="img"
      shapeRendering="crispEdges"
      viewBox={`-4 -4 ${n + 8} ${n + 8}`}
    >
      <rect x={-4} y={-4} width={n + 8} height={n + 8} fill="#ffffff" />
      {cells.map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill="#000000" />
      ))}
      <Finder x={0} y={0} />
      <Finder x={n - 7} y={0} />
      <Finder x={0} y={n - 7} />
      <g data-testid="kloda-qr-logo" shapeRendering="geometricPrecision">
        <rect x={frameOffset} y={frameOffset} width={frameSpan} height={frameSpan} rx={frameSpan * 0.22} fill="#ffffff" />
        <g transform={`translate(${logoOffset} ${logoOffset}) scale(${scale})`}>
          <rect width={120} height={120} rx={26} fill="var(--tile)" />
          <circle
            cx={60}
            cy={60}
            r={26}
            strokeWidth={10}
            strokeLinecap="round"
            strokeDasharray="122 41"
            transform="rotate(-90 60 60)"
            fill="none"
            stroke="var(--tile-ring)"
          />
          <circle cx={60} cy={60} r={7} fill="var(--brand-base)" />
        </g>
      </g>
    </svg>
  );
}

export function InvitationQr({
  payload,
  remainingMs,
  enlarged = false,
  onEnlargedChange,
}: {
  payload: string;
  remainingMs: number;
  enlarged?: boolean;
  onEnlargedChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [expiredPayload, setExpiredPayload] = useState<string | null>(null);
  const [displayMs, setDisplayMs] = useState(remainingMs);

  useEffect(() => {
    setDisplayMs(remainingMs);
    // Display fence + live 1s ticker; native elapsed time remains the authorization authority.
    const expireTimer = window.setTimeout(() => {
      setExpiredPayload(payload);
      onEnlargedChange?.(false);
    }, Math.max(0, remainingMs));
    const tick = window.setInterval(() => setDisplayMs((ms) => Math.max(0, ms - 1000)), 1000);
    return () => {
      window.clearTimeout(expireTimer);
      window.clearInterval(tick);
    };
  }, [payload, remainingMs, onEnlargedChange]);

  useEffect(() => {
    if (!enlarged) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onEnlargedChange?.(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enlarged, onEnlargedChange]);

  const matrix = useMemo(() => {
    try {
      const qr = QRCode.create(payload, { errorCorrectionLevel: 'H' });
      const n = qr.modules.size;
      const cells: [number, number][] = [];
      const pad = Math.floor((n * 0.2) / 2);
      const mid = (n - 1) / 2;
      for (let y = 0; y < n; y += 1) {
        for (let x = 0; x < n; x += 1) {
          const inCenter = Math.abs(x - mid) <= pad && Math.abs(y - mid) <= pad;
          if (!isFinder(x, y, n) && !inCenter && qr.modules.get(y, x)) {
            cells.push([x, y]);
          }
        }
      }
      return { n, cells };
    } catch {
      return null;
    }
  }, [payload]);

  if (expiredPayload === payload) {
    return (
      <div className="pairing-qr-stage">
        <p className="pairing-attention" role="status">
          {t('pairing.qrUnavailable')}
        </p>
      </div>
    );
  }

  if (!matrix) {
    return (
      <div className="pairing-qr-stage">
        <div className="pairing-qr-placeholder" role="alert">
          <QrCode aria-hidden="true" size={40} />
          <p>{t('pairing.qrFailed')}</p>
        </div>
      </div>
    );
  }

  const { n, cells } = matrix;
  const countdownText = formatCountdown(displayMs);

  return (
    <div className="my-5">
      <div className="pairing-qr-stage pairing-qr-stage-light !my-0">
        <QrSvg alt={t('pairing.qrAlt')} cells={cells} className="pairing-qr-image" n={n} />
      </div>
      {enlarged && (
        <div
          className="pairing-modal-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) onEnlargedChange?.(false);
          }}
        >
          <div
            aria-label={t('pairing.qrAlt')}
            aria-modal="true"
            className="pairing-modal pairing-qr-modal"
            role="dialog"
          >
            <div className="mb-4 flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold tabular-nums text-primary-text">
                <Clock aria-hidden="true" size={15} />
                {countdownText}
              </span>
              <button
                aria-label={t('pairing.qrCloseEnlarged')}
                className="pairing-button !min-h-9 !px-3 !text-xs"
                onClick={() => onEnlargedChange?.(false)}
                type="button"
              >
                <X aria-hidden="true" size={16} />
                {t('pairing.qrCloseEnlarged')}
              </button>
            </div>
            <div className="pairing-qr-stage pairing-qr-stage-light !my-0">
              <QrSvg alt={t('pairing.qrAlt')} cells={cells} className="pairing-qr-image-enlarged" n={n} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
