import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Clock, Maximize2, QrCode, X } from 'lucide-react';
import QRCode from 'qrcode';

function isFinder(x: number, y: number, n: number) {
  return (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
}

function formatCountdown(ms: number): string {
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
    </svg>
  );
}

export function InvitationQr({ payload, remainingMs }: { payload: string; remainingMs: number }) {
  const { t } = useTranslation();
  const [expiredPayload, setExpiredPayload] = useState<string | null>(null);
  const [displayMs, setDisplayMs] = useState(remainingMs);
  const [enlarged, setEnlarged] = useState(false);

  useEffect(() => {
    setDisplayMs(remainingMs);
    // Display fence + live 1s ticker; native elapsed time remains the authorization authority.
    const expireTimer = window.setTimeout(() => {
      setExpiredPayload(payload);
      setEnlarged(false);
    }, Math.max(0, remainingMs));
    const tick = window.setInterval(() => setDisplayMs((ms) => Math.max(0, ms - 1000)), 1000);
    return () => {
      window.clearTimeout(expireTimer);
      window.clearInterval(tick);
    };
  }, [payload, remainingMs]);

  useEffect(() => {
    if (!enlarged) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setEnlarged(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enlarged]);

  const matrix = useMemo(() => {
    try {
      const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
      const n = qr.modules.size;
      const cells: [number, number][] = [];
      for (let y = 0; y < n; y += 1) {
        for (let x = 0; x < n; x += 1) {
          if (!isFinder(x, y, n) && qr.modules.get(y, x)) {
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
    <div className="my-5 space-y-3">
      <div className="pairing-qr-stage pairing-qr-stage-light !my-0">
        <QrSvg alt={t('pairing.qrAlt')} cells={cells} className="pairing-qr-image" n={n} />
      </div>
      <div className="flex items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface-2/40 px-3 py-2 text-sm">
        <span className="inline-flex items-center gap-1.5 text-secondary-text">
          <Clock aria-hidden="true" size={14} />
          {t('ui.countdown')}
        </span>
        <div className="flex items-center gap-3">
          <span className="font-semibold tabular-nums text-primary-text">{countdownText}</span>
          <button
            className="pairing-button !min-h-8 !px-2.5 !text-xs"
            onClick={() => setEnlarged(true)}
            type="button"
          >
            <Maximize2 aria-hidden="true" size={14} />
            {t('pairing.qrEnlarge')}
          </button>
        </div>
      </div>
      {enlarged && (
        <div
          className="pairing-modal-backdrop"
          onClick={(event) => {
            if (event.target === event.currentTarget) setEnlarged(false);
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
                onClick={() => setEnlarged(false)}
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
