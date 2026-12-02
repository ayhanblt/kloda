import { Cloud, Globe, HardDrive, Network, Server, Terminal } from 'lucide-react';

const DROPBOX_ICON_PATH =
  'M6 1.807L0 5.629l6 3.822 6-3.822L6 1.807zm12 0l-6 3.822 6 3.822 6-3.822-6-3.822zM0 13.274l6 3.822 6-3.822-6-3.822-6 3.822zm18-3.822l-6 3.822 6 3.822 6-3.822-6-3.822zM6 18.371l6 3.822 6-3.822-6-3.822-6 3.822z';

const ONEDRIVE_ICON_PATH =
  'M5.40 16.39A3.2 3.2 0 0 1 5.12 10.00A4.1 4.1 0 0 1 12.62 7.34A5.0 5.0 0 0 0 9.13 10.42A4.4 4.4 0 0 0 5.40 16.39Z' +
  'M9.50 18.00A3.2 3.2 0 0 1 10.04 11.65A3.8 3.8 0 0 1 17.60 12.25A3.0 3.0 0 0 1 18.80 18.00H9.50Z';

const YANDEX_DISK_ICON_PATH =
  'M21.16 8.51C22.24 11.18 19.04 14.98 14.02 17.01C9.00 19.03 4.06 18.52 2.99 15.86C1.91 13.19 5.11 9.39 10.13 7.36C15.15 5.34 20.09 5.85 21.16 8.51Z' +
  'M15.39 9.98C15.77 10.93 14.47 12.35 12.47 13.16C10.47 13.97 8.54 13.85 8.16 12.90C7.78 11.96 9.09 10.54 11.08 9.73C13.08 8.92 15.01 9.04 15.39 9.98Z';

function renderGlyph(provider: string, kind?: 'cloud' | 'protocol') {
  if (provider === 'dropbox') {
    return (
      <svg aria-hidden="true" className="size-5" fill="currentColor" viewBox="-1 -1 26 26">
        <path d={DROPBOX_ICON_PATH} />
      </svg>
    );
  }
  if (provider === 'onedrive') {
    return (
      <svg aria-hidden="true" className="size-5" fill="currentColor" viewBox="0 0 24 24">
        <path d={ONEDRIVE_ICON_PATH} />
      </svg>
    );
  }
  if (provider === 'nextcloud') {
    return (
      <svg aria-hidden="true" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
        <circle cx={4.8} cy={12} r={2.3} />
        <circle cx={12} cy={12} r={4.1} />
        <circle cx={19.2} cy={12} r={2.3} />
      </svg>
    );
  }
  if (provider === 'yandex' || provider === 'yandex-disk') {
    return (
      <svg aria-hidden="true" className="size-5" fill="currentColor" viewBox="0 0 24 24">
        <path d={YANDEX_DISK_ICON_PATH} fillRule="evenodd" />
      </svg>
    );
  }
  if (provider === 'webdav') return <Globe aria-hidden="true" size={20} />;
  if (provider === 'smb') return <Network aria-hidden="true" size={20} />;
  if (provider === 'ftp' || provider === 'ftps') return <Server aria-hidden="true" size={20} />;
  if (provider === 'sftp') return <Terminal aria-hidden="true" size={20} />;
  return kind === 'cloud' ? <Cloud aria-hidden="true" size={20} /> : <HardDrive aria-hidden="true" size={20} />;
}

/** Monochrome provider tile icon for V1 cloud brands and network protocols. */
export function ProviderIcon({
  provider,
  kind,
  className = '',
}: {
  provider: string;
  kind?: 'cloud' | 'protocol';
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={`inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-primary-text ${className}`}
    >
      {renderGlyph(provider, kind)}
    </div>
  );
}
