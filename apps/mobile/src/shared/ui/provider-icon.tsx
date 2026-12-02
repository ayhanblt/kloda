import { Cloud, Globe, HardDrive, Network, Server, Terminal } from 'lucide-react-native';
import Svg, { Circle, Path } from 'react-native-svg';

export const DROPBOX_ICON_PATH =
  'M6 1.807L0 5.629l6 3.822 6-3.822L6 1.807zm12 0l-6 3.822 6 3.822 6-3.822-6-3.822zM0 13.274l6 3.822 6-3.822-6-3.822-6 3.822zm18-3.822l-6 3.822 6 3.822 6-3.822-6-3.822zM6 18.371l6 3.822 6-3.822-6-3.822-6 3.822z';

export const ONEDRIVE_ICON_PATH =
  'M5.40 16.39A3.2 3.2 0 0 1 5.12 10.00A4.1 4.1 0 0 1 12.62 7.34A5.0 5.0 0 0 0 9.13 10.42A4.4 4.4 0 0 0 5.40 16.39Z' +
  'M9.50 18.00A3.2 3.2 0 0 1 10.04 11.65A3.8 3.8 0 0 1 17.60 12.25A3.0 3.0 0 0 1 18.80 18.00H9.50Z';

export const YANDEX_DISK_ICON_PATH =
  'M21.16 8.51C22.24 11.18 19.04 14.98 14.02 17.01C9.00 19.03 4.06 18.52 2.99 15.86C1.91 13.19 5.11 9.39 10.13 7.36C15.15 5.34 20.09 5.85 21.16 8.51Z' +
  'M15.39 9.98C15.77 10.93 14.47 12.35 12.47 13.16C10.47 13.97 8.54 13.85 8.16 12.90C7.78 11.96 9.09 10.54 11.08 9.73C13.08 8.92 15.01 9.04 15.39 9.98Z';

/** Monochrome brand marks for V1 cloud providers and distinct icons for network protocols. */
export function ProviderIcon({
  provider,
  size = 20,
  color,
  kind,
}: {
  provider: string;
  size?: number;
  color: string;
  kind?: 'cloud' | 'protocol';
}) {
  if (provider === 'dropbox') {
    return (
      <Svg width={size} height={size} viewBox="-1 -1 26 26" accessible={false}>
        <Path fill={color} d={DROPBOX_ICON_PATH} />
      </Svg>
    );
  }
  if (provider === 'onedrive') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
        <Path fill={color} d={ONEDRIVE_ICON_PATH} />
      </Svg>
    );
  }
  if (provider === 'nextcloud') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
        <Circle cx={4.8} cy={12} r={2.3} stroke={color} strokeWidth={2} fill="none" />
        <Circle cx={12} cy={12} r={4.1} stroke={color} strokeWidth={2} fill="none" />
        <Circle cx={19.2} cy={12} r={2.3} stroke={color} strokeWidth={2} fill="none" />
      </Svg>
    );
  }
  if (provider === 'yandex' || provider === 'yandex-disk') {
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24" accessible={false}>
        <Path fill={color} fillRule="evenodd" d={YANDEX_DISK_ICON_PATH} />
      </Svg>
    );
  }
  if (provider === 'webdav') return <Globe size={size} color={color} />;
  if (provider === 'smb') return <Network size={size} color={color} />;
  if (provider === 'ftp' || provider === 'ftps') return <Server size={size} color={color} />;
  if (provider === 'sftp') return <Terminal size={size} color={color} />;
  return kind === 'cloud' ? <Cloud size={size} color={color} /> : <HardDrive size={size} color={color} />;
}
