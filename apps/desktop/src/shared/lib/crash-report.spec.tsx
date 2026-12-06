import { describe, expect, it } from 'vitest';
import { buildCrashGithubIssueUrl, buildCrashMailtoUrl, buildCrashReport, sanitizeDiagnosticText } from './crash-report';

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
});
