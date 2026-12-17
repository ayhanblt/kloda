// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  detectUnsupportedEnvironment,
  resolveSupportedLocale,
  unsupportedEnvironmentCopy,
} from './system-requirements.js';

describe('system-requirements', () => {
  it('flags 32-bit Windows before domain check', () => {
    const isDomain = vi.fn(() => true);
    expect(detectUnsupportedEnvironment({ platform: 'win32', arch: 'ia32', isWindowsDomainJoined: isDomain })).toBe('windows_32bit');
    expect(isDomain).not.toHaveBeenCalled();
  });

  it('flags domain-joined 64-bit Windows and allows personal x64/arm64 Windows', () => {
    expect(detectUnsupportedEnvironment({ platform: 'win32', arch: 'x64', isWindowsDomainJoined: () => true })).toBe('windows_domain_joined');
    expect(detectUnsupportedEnvironment({ platform: 'win32', arch: 'x64', isWindowsDomainJoined: () => false })).toBeNull();
    expect(detectUnsupportedEnvironment({ platform: 'win32', arch: 'arm64', isWindowsDomainJoined: () => false })).toBeNull();
  });

  it('flags Intel macOS and allows Apple Silicon macOS', () => {
    expect(detectUnsupportedEnvironment({ platform: 'darwin', arch: 'x64', isWindowsDomainJoined: () => false })).toBe('macos_intel');
    expect(detectUnsupportedEnvironment({ platform: 'darwin', arch: 'arm64', isWindowsDomainJoined: () => false })).toBeNull();
  });

  it('returns TR, EN, and DE copy for every unsupported reason', () => {
    expect(resolveSupportedLocale('tr-TR')).toBe('tr');
    expect(resolveSupportedLocale('de-DE')).toBe('de');
    expect(resolveSupportedLocale('fr-FR')).toBe('en');
    for (const locale of ['tr', 'en', 'de']) {
      for (const reason of ['windows_32bit', 'windows_domain_joined', 'macos_intel'] as const) {
        const copy = unsupportedEnvironmentCopy(reason, locale);
        expect(copy.title.length).toBeGreaterThan(0);
        expect(copy.message.length).toBeGreaterThan(0);
        expect(copy.detail.length).toBeGreaterThan(0);
        expect(copy.okLabel.length).toBeGreaterThan(0);
      }
    }
  });
});
