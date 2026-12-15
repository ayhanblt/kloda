export const CRASH_REPORT_EMAIL = 'ayhanbulut91@gmail.com';
export const CRASH_REPORT_GITHUB_ISSUES = 'https://github.com/ayhanblt/kloda/issues/new';

export interface CrashReportInput {
  error: unknown;
  context?: string;
  appVersion?: string;
}

export interface SanitizedCrashReport {
  title: string;
  body: string;
  timestampUtc: string;
}

/** Redacts user paths, IPs, emails, URL query strings, tokens, and long hex/base64 blobs. */
export function sanitizeDiagnosticText(raw: string, maxLength = 2400): string {
  let text = raw
    .replace(/(?:\/Users|\/home)\/[^/\s:)]+/gi, '<user-home>')
    .replace(/[A-Za-z]:\\Users\\[^\\\s:)]+/gi, '<user-home>')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<redacted-email>')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '<redacted-ip>')
    .replace(/https?:\/\/([^\s/?#]+)\/[^\s?#]*\?[^\s#]*/gi, 'https://$1/<redacted-query>')
    .replace(/(bearer\s+|token[=:\s]+|secret[=:\s]+|password[=:\s]+|key[=:\s]+)[^\s,;]+/gi, '$1<redacted>')
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, '<redacted-hex>')
    .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}\b/g, '<redacted-blob>');
  if (text.length > maxLength) {
    text = `${text.slice(0, maxLength)}\n...(truncated)`;
  }
  return text.trim();
}

export function buildCrashReport({ error, context, appVersion }: CrashReportInput): SanitizedCrashReport {
  const errObj = error instanceof Error ? error : null;
  const name = sanitizeDiagnosticText(errObj?.name ?? 'Error', 80);
  const rawMessage = errObj?.message ?? (typeof error === 'string' ? error : 'Unexpected error');
  const message = sanitizeDiagnosticText(rawMessage, 320);
  const stack = errObj?.stack ? sanitizeDiagnosticText(errObj.stack, 1800) : '';
  const platform = typeof navigator !== 'undefined' ? navigator.platform || 'desktop' : 'desktop';
  const timestampUtc = new Date().toISOString();
  const title = `[Desktop Crash] ${name}: ${message.slice(0, 80)}`;
  const lines = [
    `Kloda Desktop v${appVersion ?? '1.0.0'} (${platform})`,
    `Time (UTC): ${timestampUtc}`,
    ...(context ? [`Context: ${sanitizeDiagnosticText(context, 120)}`] : []),
    `Error: ${name}: ${message}`,
    ...(stack ? ['', 'Stack:', stack] : []),
  ];
  return { title, body: lines.join('\n'), timestampUtc };
}

export function buildCrashMailtoUrl(report: SanitizedCrashReport): string {
  return `mailto:${CRASH_REPORT_EMAIL}?subject=${encodeURIComponent(report.title)}&body=${encodeURIComponent(report.body)}`;
}

export function buildCrashGithubIssueUrl(report: SanitizedCrashReport): string {
  return `${CRASH_REPORT_GITHUB_ISSUES}?title=${encodeURIComponent(report.title)}&body=${encodeURIComponent(report.body)}`;
}

const STARTUP_DIAGNOSTIC_RE = /^KLODA_STARTUP [A-Za-z0-9_=(), -]{1,240}$/;
const SAFE_TOKEN_RE = /^[A-Za-z0-9._+-]{1,32}$/;

export function isSafeStartupDiagnostic(value: unknown): value is string {
  return typeof value === 'string' && STARTUP_DIAGNOSTIC_RE.test(value.trim());
}

export interface PairingIssueInput {
  errorCode: string;
  appVersion?: string;
  platform?: string;
  arch?: string;
  diagnostic?: string;
}

export function buildPairingIssueReport(input: PairingIssueInput): SanitizedCrashReport {
  const errorCode = SAFE_TOKEN_RE.test(input.errorCode) ? input.errorCode : 'outcome_unknown';
  const appVersion = input.appVersion && SAFE_TOKEN_RE.test(input.appVersion) ? input.appVersion : 'unknown';
  const rawPlatform = input.platform ?? (typeof navigator !== 'undefined' ? navigator.platform : 'desktop');
  const platform = SAFE_TOKEN_RE.test(rawPlatform) ? rawPlatform : 'desktop';
  const arch = input.arch && SAFE_TOKEN_RE.test(input.arch) ? input.arch : undefined;
  const diagnostic = isSafeStartupDiagnostic(input.diagnostic) ? input.diagnostic.trim() : undefined;
  const timestampUtc = new Date().toISOString();
  const env = arch ? `${platform}/${arch}` : platform;
  const title = `[Desktop Pairing] ${errorCode}`;
  const lines = [
    `Kloda Desktop v${appVersion} (${env})`,
    `Time (UTC): ${timestampUtc}`,
    `Error code: ${errorCode}`,
    ...(diagnostic ? [`Diagnostic: ${diagnostic}`] : []),
  ];
  return { title, body: lines.join('\n'), timestampUtc };
}
