import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export type UnsupportedEnvironmentReason =
  | 'windows_32bit'
  | 'windows_domain_joined'
  | 'macos_intel';

export interface EnvironmentProbe {
  platform: string;
  arch: string;
  isWindowsDomainJoined: () => boolean;
}

export interface UnsupportedEnvironmentCopy {
  title: string;
  message: string;
  detail: string;
  okLabel: string;
}

type SupportedLocale = 'tr' | 'en' | 'de';

export function resolveSupportedLocale(locale: string | undefined): SupportedLocale {
  const normalized = (locale ?? '').trim().toLowerCase();
  if (normalized.startsWith('tr')) return 'tr';
  if (normalized.startsWith('de')) return 'de';
  return 'en';
}

export function detectUnsupportedEnvironment(
  probe: EnvironmentProbe,
): UnsupportedEnvironmentReason | null {
  if (probe.platform === 'win32') {
    if (probe.arch === 'ia32') return 'windows_32bit';
    if (probe.isWindowsDomainJoined()) return 'windows_domain_joined';
  }
  if (probe.platform === 'darwin' && probe.arch === 'x64') {
    return 'macos_intel';
  }
  return null;
}

const COPY: Record<SupportedLocale, Record<UnsupportedEnvironmentReason, UnsupportedEnvironmentCopy>> = {
  tr: {
    windows_32bit: {
      title: 'Kloda — Sistem Gereksinimi',
      message: 'Kloda bu bilgisayarda çalıştırılamıyor.',
      detail: 'Kloda Masaüstü yalnızca 64-bit (x64 veya ARM64) Windows sistemlerini destekler. 32-bit Windows desteklenmemektedir.',
      okLabel: 'Kapat',
    },
    windows_domain_joined: {
      title: 'Kloda — Sistem Gereksinimi',
      message: 'Kloda kurumsal etki alanı (Active Directory) bilgisayarlarında çalıştırılamıyor.',
      detail: 'Bu bilgisayar bir kurumsal etki alanına bağlı olduğu için yerel güvenlik deposu kısıtlamaları nedeniyle Kloda başlatılamıyor. Lütfen kişisel bir Windows bilgisayarda deneyin.',
      okLabel: 'Kapat',
    },
    macos_intel: {
      title: 'Kloda — Sistem Gereksinimi',
      message: 'Kloda bu Mac’te çalıştırılamıyor.',
      detail: 'Kloda Masaüstü yalnızca Apple Silicon (M1 veya üzeri) Mac bilgisayarları destekler. Intel işlemcili Mac modelleri desteklenmemektedir.',
      okLabel: 'Kapat',
    },
  },
  en: {
    title: 'Kloda — System Requirements',
    message: 'Kloda cannot run on this computer.',
    detail: 'Placeholder',
    okLabel: 'Close',
  } as never,
  de: {
    title: 'Kloda — Systemanforderungen',
    message: 'Kloda kann auf diesem Computer nicht ausgeführt werden.',
    detail: 'Placeholder',
    okLabel: 'Schließen',
  } as never,
};

COPY.en = {
  windows_32bit: {
    title: 'Kloda — System Requirements',
    message: 'Kloda cannot run on this computer.',
    detail: 'Kloda Desktop only supports 64-bit (x64 or ARM64) Windows systems. 32-bit Windows is not supported.',
    okLabel: 'Close',
  },
  windows_domain_joined: {
    title: 'Kloda — System Requirements',
    message: 'Kloda cannot run on Active Directory domain-joined computers.',
    detail: 'This computer is joined to a corporate domain whose local security storage policies prevent Kloda from starting. Please use a personal Windows computer.',
    okLabel: 'Close',
  },
  macos_intel: {
    title: 'Kloda — System Requirements',
    message: 'Kloda cannot run on this Mac.',
    detail: 'Kloda Desktop only supports Apple Silicon (M1 or later) Macs. Intel-based Mac models are not supported.',
    okLabel: 'Close',
  },
};

COPY.de = {
  windows_32bit: {
    title: 'Kloda — Systemanforderungen',
    message: 'Kloda kann auf diesem Computer nicht ausgeführt werden.',
    detail: 'Kloda Desktop unterstützt nur 64-Bit-Windows-Systeme (x64 oder ARM64). 32-Bit-Windows wird nicht unterstützt.',
    okLabel: 'Schließen',
  },
  windows_domain_joined: {
    title: 'Kloda — Systemanforderungen',
    message: 'Kloda kann auf Computern in einer Active-Directory-Domäne nicht ausgeführt werden.',
    detail: 'Dieser Computer ist mit einer Unternehmensdomäne verbunden, deren lokale Sicherheitsrichtlinien den Start von Kloda verhindern. Bitte verwenden Sie einen privaten Windows-PC.',
    okLabel: 'Schließen',
  },
  macos_intel: {
    title: 'Kloda — Systemanforderungen',
    message: 'Kloda kann auf diesem Mac nicht ausgeführt werden.',
    detail: 'Kloda Desktop unterstützt nur Macs mit Apple Silicon (M1 oder neuer). Intel-basierte Macs werden nicht unterstützt.',
    okLabel: 'Schließen',
  },
};

export function unsupportedEnvironmentCopy(
  reason: UnsupportedEnvironmentReason,
  locale: string | undefined,
): UnsupportedEnvironmentCopy {
  return COPY[resolveSupportedLocale(locale)][reason];
}

interface NativeLifecycleAddon {
  registerWindowsRestart?(): void;
  isWindowsDomainJoined?(): boolean;
}

const require = createRequire(import.meta.url);

export function loadNativeLifecycle(): NativeLifecycleAddon | null {
  try {
    return require(fileURLToPath(new URL('../../native/kloda_pairing.node', import.meta.url))) as NativeLifecycleAddon;
  } catch {
    return null;
  }
}
