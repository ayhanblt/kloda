import { Platform } from 'react-native';
import { configuredAppVersion } from '../config/app-version';

export const CRASH_REPORT_EMAIL = 'ayhanbulut91@gmail.com';
export const CRASH_REPORT_GITHUB_ISSUES = 'https://github.com/ayhanblt/kloda/issues/new';

export interface CrashReportInput {
  error: unknown;
  context?: string;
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

export function buildCrashReport({ error, context }: CrashReportInput): SanitizedCrashReport {
  const errObj = error instanceof Error ? error : null;
  const name = sanitizeDiagnosticText(errObj?.name ?? 'Error', 80);
  const rawMessage = errObj?.message ?? (typeof error === 'string' ? error : 'Unexpected error');
  const message = sanitizeDiagnosticText(rawMessage, 320);
  const stack = errObj?.stack ? sanitizeDiagnosticText(errObj.stack, 1800) : '';
  const version = configuredAppVersion() ?? 'unknown';
  const platform = `${Platform.OS} ${String(Platform.Version ?? '')}`.trim();
  const timestampUtc = new Date().toISOString();
  const title = `[Mobile Crash] ${name}: ${message.slice(0, 80)}`;
  const lines = [
    `Kloda Mobile v${version} (${platform})`,
    `Time (UTC): ${timestampUtc}`,
    ...(context ? [`Context: ${sanitizeDiagnosticText(context, 120)}`] : []),
    `Error: ${name}: ${message}`,
    ...(stack ? ['', 'Stack:', stack] : []),
  ];
  return { title, body: lines.join('\n'), timestampUtc };
}

function formatCrashBodyWithNote(body: string, userNote?: string): string {
  const trimmed = userNote?.trim() ?? '';
  if (!trimmed) return body;
  const cleanNote = sanitizeDiagnosticText(trimmed, 1000);
  if (!cleanNote) return body;
  return `${body}\n\nUser note:\n${cleanNote}`;
}

export function buildCrashMailtoUrl(report: SanitizedCrashReport, userNote?: string): string {
  const fullBody = formatCrashBodyWithNote(report.body, userNote);
  return `mailto:${CRASH_REPORT_EMAIL}?subject=${encodeURIComponent(report.title)}&body=${encodeURIComponent(fullBody)}`;
}

export function buildCrashGithubIssueUrl(report: SanitizedCrashReport, userNote?: string): string {
  const fullBody = formatCrashBodyWithNote(report.body, userNote);
  return `${CRASH_REPORT_GITHUB_ISSUES}?title=${encodeURIComponent(report.title)}&body=${encodeURIComponent(fullBody)}`;
}
