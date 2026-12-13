import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';

const errorCodes: Record<string, true> = {
  invalid_qr: true, unsupported_version: true, lan_unavailable: true, cellular_disabled: true,
  remote_unavailable: true, turn_quota_exceeded: true, native_unsupported: true,
  identity_unavailable: true, continuity_lost: true, tls_rejected: true, proof_rejected: true,
  invitation_expired: true, candidate_stale: true, already_paired: true, storage_failure: true,
  connection_closed: true, outcome_unknown: true, cancelled: true, revoked: true,
  acl_busy: true, acl_unavailable: true, backup_unavailable: true, backup_permission_denied: true,
  backup_path_rejected: true, backup_scope_changed: true,
  backup_full: true, backup_busy: true,
};

export function trusted(
  event: IpcMainInvokeEvent,
  window: BrowserWindow | null,
  cleanupOnly = false,
  requireFocus = true,
): void {
  if (!window || window.isDestroyed() ||
    (!cleanupOnly && (!window.isVisible() || window.isMinimized() || (requireFocus && !window.isFocused()))) ||
    event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
    throw Object.assign(new Error('candidate_stale'), { code: 'candidate_stale' });
  }
  const actual = new URL(event.senderFrame.url);
  const expected = process.env.VITE_DEV_SERVER_URL ? new URL(process.env.VITE_DEV_SERVER_URL)
    : new URL('../../renderer/index.html', import.meta.url);
  if (actual.protocol !== expected.protocol || actual.origin !== expected.origin ||
    actual.pathname !== expected.pathname || actual.search !== expected.search) {
    throw Object.assign(new Error('candidate_stale'), { code: 'candidate_stale' });
  }
}

export function reference(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(value)) {
    throw Object.assign(new Error('candidate_stale'), { code: 'candidate_stale' });
  }
}

export function generation(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !/^[0-9]{1,20}$/.test(value)) {
    throw Object.assign(new Error('candidate_stale'), { code: 'candidate_stale' });
  }
}

export function code(error: unknown): string {
  if (error && typeof error === 'object') {
    const source = error as Record<string, unknown>;
    for (const field of ['code', 'message'] as const) {
      const value = Object.hasOwn(source, field) ? source[field] : undefined;
      if (typeof value === 'string' && Object.hasOwn(errorCodes, value)) return value;
    }
  }
  return 'outcome_unknown';
}
