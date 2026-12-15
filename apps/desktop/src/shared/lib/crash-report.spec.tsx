import { describe, expect, it } from 'vitest';
import {
  buildCrashGithubIssueUrl,
  buildCrashMailtoUrl,
  buildCrashReport,
  buildPairingIssueReport,
  isSafeStartupDiagnostic,
  sanitizeDiagnosticText,
} from './crash-report';

describe('desktop crash-report sanitizer', () => {
  it('redacts paths, IPs, emails, and tokens', () => {
    const raw = 'Error at /Users/ayhanblt/Kloda/data.db ip 10.0.0.5 user@test.com token=abcd1234';
    const clean = sanitizeDiagnosticText(raw);
    expect(clean).not.toContain('ayhanblt');
    expect(clean).not.toContain('10.0.0.5');
    expect(clean).not.toContain('user@test.com');
    expect(clean).not.toContain('abcd1234');
  });

  it('builds mailto and GitHub issue URLs', () => {
    const report = buildCrashReport({ error: new Error('Render crash'), context: 'receiver' });
    expect(buildCrashMailtoUrl(report)).toContain('mailto:ayhanbulut91@gmail.com');
    expect(buildCrashGithubIssueUrl(report)).toContain('https://github.com/ayhanblt/kloda/issues/new');
  });

  it('builds path-free pairing issue reports and strictly allowlists startup diagnostics', () => {
    const valid = 'KLODA_STARTUP stage=Storage operation=Some(OpenDir) code=storage_failure win32=Some(32)';
    expect(isSafeStartupDiagnostic(valid)).toBe(true);
    expect(isSafeStartupDiagnostic('KLODA_STARTUP path=C:\\Users\\Alice\\AppData')).toBe(false);
    expect(isSafeStartupDiagnostic('KLODA_STARTUP path=/Users/alice/pairing')).toBe(false);
    expect(isSafeStartupDiagnostic('KLODA_STARTUP line1\nline2')).toBe(false);
    expect(isSafeStartupDiagnostic('OTHER_PREFIX stage=Storage')).toBe(false);

    const report = buildPairingIssueReport({
      errorCode: 'storage_failure',
      appVersion: '1.0.1',
      platform: 'win32',
      arch: 'x64',
      diagnostic: valid,
    });
    expect(report.title).toBe('[Desktop Pairing] storage_failure');
    expect(report.body).toContain('Kloda Desktop v1.0.1 (win32/x64)');
    expect(report.body).toContain('Error code: storage_failure');
    expect(report.body).toContain(`Diagnostic: ${valid}`);
    expect(buildCrashGithubIssueUrl(report)).toContain('https://github.com/ayhanblt/kloda/issues/new?title=');

    const tainted = buildPairingIssueReport({
      errorCode: 'C:\\Users\\Secret',
      appVersion: '/Users/secret',
      platform: 'win32/evil',
      arch: 'x64\\bad',
      diagnostic: 'KLODA_STARTUP C:\\Users\\Secret',
    });
    expect(tainted.title).toBe('[Desktop Pairing] outcome_unknown');
    expect(tainted.body).not.toContain('Secret');
    expect(tainted.body).not.toContain('secret');
    expect(tainted.body).not.toContain('Diagnostic:');
  });
});
