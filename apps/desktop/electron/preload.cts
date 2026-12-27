import { contextBridge, ipcRenderer } from 'electron';

async function pairingInvoke(method: string, ...args: unknown[]): Promise<unknown> {
  const reply: unknown = await ipcRenderer.invoke(`kloda:pairing:${method}`, ...args);
  if (!reply || typeof reply !== 'object' || !('ok' in reply)) return Promise.reject({ code: 'outcome_unknown' });
  if (reply.ok !== true) {
    const code = 'code' in reply && typeof reply.code === 'string' ? reply.code : 'outcome_unknown';
    // Plain data survives the contextBridge promise boundary; Error custom properties do not.
    return Promise.reject({ code });
  }
  return 'value' in reply ? reply.value : undefined;
}

contextBridge.exposeInMainWorld('kloda', {
  webdav: {
    issues: () => ipcRenderer.invoke('kloda:webdav:issues'),
    review: (id: string, action: 'recheck' | 'keep_both' | 'skip', language: 'tr' | 'en' | 'de') => ipcRenderer.invoke('kloda:webdav:review', id, action, language),
  },
  background: {
    activity: (after?: string) => pairingInvoke('activity', after),
    status: () => ipcRenderer.invoke('kloda:background:status'),
    setAutostart: (enabled: boolean) => ipcRenderer.invoke('kloda:background:autostart', enabled),
    setRemotePcAccess: (enabled: boolean) => ipcRenderer.invoke('kloda:background:remote-pc-access', enabled),
    quit: () => ipcRenderer.invoke('kloda:background:quit'),
    confirmQuit: (confirmed: boolean) => ipcRenderer.invoke('kloda:background:confirm-quit', confirmed),
    onQuitPrompt: (listener: (payload: { active: boolean }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: { active: boolean }) => listener(payload);
      ipcRenderer.on('kloda:background:quit-prompt', handler);
      return () => { ipcRenderer.removeListener('kloda:background:quit-prompt', handler); };
    },
  },
  backups: {
    list: (after?: string, trash = false) => pairingInvoke(trash ? 'backup-trash-list' : 'backup-list', after),
    trash: (ids: string[], language: string) => pairingInvoke('backup-trash', ids, language),
    restore: (ids: string[], language: string) => pairingInvoke('backup-restore', ids, language),
  },
  devices: {
    removeDevice: (record: string, language: string) => pairingInvoke('device-remove', record, language),
    list: (after?: string) => pairingInvoke('devices', after),
    approveBackup: (record: string, language?: string, theme?: string) => pairingInvoke('device-approve', record, language, theme),
    revokeBackup: (record: string) => pairingInvoke('device-revoke', record),
  },
  pairing: {
    status: () => pairingInvoke('status'),
    createInvitation: () => pairingInvoke('create'),
    approve: (operation: string, generation: string) => pairingInvoke('approve', operation, generation),
    deny: (operation: string, generation: string) => pairingInvoke('deny', operation, generation),
    cancel: (operation: string) => pairingInvoke('cancel', operation),
    resume: (record: string) => pairingInvoke('resume', record),
    approveBackup: (record: string, language?: string, theme?: string) => pairingInvoke('approve-backup', record, language, theme),
    revokeBackup: (record: string) => pairingInvoke('revoke-backup', record),
    diagnostic: () => pairingInvoke('diagnostic'),
    close: () => pairingInvoke('close'),
  },
  getDraft: () => ipcRenderer.invoke('kloda:get-draft'),
  getProgress: () => ipcRenderer.invoke('kloda:get-progress'),
  pickSources: () => ipcRenderer.invoke('kloda:pick-sources'),
  removeSource: (id: string) => ipcRenderer.invoke('kloda:remove-source', id),
  clearStorage: () => ipcRenderer.invoke('kloda:clear-storage'),
  openExternal: (url: string) => ipcRenderer.invoke('kloda:open-external', url),
  saveSchedule: (intervalHours: 12 | 24, localTime: string) => ipcRenderer.invoke('kloda:save-schedule', intervalHours, localTime),
  saveStorage: (storage: { endpoint: string; password: string; targetPath: string; username: string }) => ipcRenderer.invoke('kloda:save-storage', storage),
  startSync: () => ipcRenderer.invoke('kloda:start-sync'),
  testStorage: () => ipcRenderer.invoke('kloda:test-storage'),
});
