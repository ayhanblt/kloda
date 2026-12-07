import { buildCrashGithubIssueUrl, buildCrashMailtoUrl, buildCrashReport, sanitizeDiagnosticText } from './crash-report';

describe('crash-report sanitizer', () => {
  it('redacts user home paths, IPs, emails, tokens, and long hex/base64 blobs', () => {
    const raw = [
      'Failed at /Users/ayhanblt/Documents/secret.jpg',
      'Win path C:\\Users\\ayhan\\Desktop\\file.txt',
      'Peer 192.168.1.42:8443',
      'User user@example.com',
      'Authorization: Bearer abcdef1234567890abcdef1234567890',
      'Hash 0123456789abcdef0123456789abcdef01234567',
      'Query https://cloud.example.com/dav/file?token=secret123',
    ].join('\n');
    const clean = sanitizeDiagnosticText(raw);
    expect(clean).not.toContain('ayhanblt');
    expect(clean).not.toContain('192.168.1.42');
    expect(clean).not.toContain('user@example.com');
    expect(clean).not.toContain('abcdef1234567890');
    expect(clean).not.toContain('secret123');
    expect(clean).toContain('<user-home>');
    expect(clean).toContain('<redacted-ip>');
    expect(clean).toContain('<redacted-email>');
  });

  it('builds mailto and GitHub issue URLs with sanitized content', () => {
    const err = new Error('Boom at /Users/alice/photo.png');
    const report = buildCrashReport({ error: err, context: 'home-sync' });
    expect(report.body).not.toContain('alice');
    expect(report.body).toContain('Context: home-sync');
    const mailto = buildCrashMailtoUrl(report);
    const github = buildCrashGithubIssueUrl(report);
    expect(mailto.startsWith('mailto:ayhanbulut91@gmail.com?subject=')).toBe(true);
    expect(github.startsWith('https://github.com/ayhanblt/kloda/issues/new?title=')).toBe(true);

    const mailtoWithNote = buildCrashMailtoUrl(report, 'Backup failed for /Users/alice/doc.pdf');
    const githubWithNote = buildCrashGithubIssueUrl(report, 'Backup failed for /Users/alice/doc.pdf');
    expect(decodeURIComponent(mailtoWithNote)).toContain('User note:\nBackup failed for <user-home>/doc.pdf');
    expect(decodeURIComponent(githubWithNote)).toContain('User note:\nBackup failed for <user-home>/doc.pdf');
  });
});
