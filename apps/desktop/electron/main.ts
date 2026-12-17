import { app, BrowserWindow, dialog, ipcMain, powerMonitor, screen, shell } from 'electron';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DesktopSyncJournal } from './runtime/journal.js';
import { ElectronScheduleAdapter } from './runtime/scheduler.js';
import { registerWebDavHandlers } from './runtime/webdav-ipc.js';
import { storageTestReply } from './runtime/webdav-test-result.js';
import { DesktopSyncRuntime } from './runtime/runtime.js';
import { bindPairingWindow, closeNativePairing, receiverStatus, registerPairingHandlers, setDesktopRemoteEnabled, startNativeReceiver } from './runtime/pairing.js';
import { desktopDisplayName, initializeDesktopProfile } from './runtime/desktop-profile.js';
import { DesktopBackground } from './runtime/background.js';
import { backgroundLaunchArgument, DesktopAutostart } from './runtime/autostart.js';
import { isAllowedExternalUrl } from './runtime/external-url.js';
import { releaseSecurityBookmarks, restoreSecurityBookmarks } from './runtime/security-bookmarks.js';
import {
  detectUnsupportedEnvironment,
  loadNativeLifecycle,
  unsupportedEnvironmentCopy,
} from './runtime/system-requirements.js';

let primaryInstance = false;
let profile: ReturnType<typeof initializeDesktopProfile>;
try {
  profile = initializeDesktopProfile(app);
  primaryInstance = app.requestSingleInstanceLock();
} catch (error) {
  console.error('Kloda desktop initialization failed.', error);
  app.exit(1);
  throw error;
}
if (!primaryInstance) app.quit();

let mainWindow: BrowserWindow | null = null;
let runtime: DesktopSyncRuntime;
let scheduler: ElectronScheduleAdapter;
let background: DesktopBackground;
let loginLaunch = false;

function createWindow(): BrowserWindow {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  const shouldShow = !(loginLaunch && background.canHide());
  const window = new BrowserWindow({
    title: desktopDisplayName,
    width,
    height,
    minWidth: 420,
    minHeight: 600,
    autoHideMenuBar: process.platform !== 'darwin',
    icon: fileURLToPath(new URL('../renderer/app-icon.png', import.meta.url)),
    show: shouldShow,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: fileURLToPath(new URL('./preload.cjs', import.meta.url)),
      sandbox: true,
    },
  });
  if (process.platform === 'win32') window.setMenuBarVisibility(false);
  if (shouldShow) window.maximize();
  else if (process.platform === 'darwin') app.dock?.hide();
  bindPairingWindow(window);
  background.attach(window);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  window.on('closed', () => { if (mainWindow === window) mainWindow = null; });
  const developmentServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (developmentServerUrl) void window.loadURL(developmentServerUrl);
  else void window.loadFile(fileURLToPath(new URL('../renderer/index.html', import.meta.url)));
  mainWindow = window;
  return window;
}

function showWindow(): BrowserWindow {
  if (process.platform === 'darwin') void app.dock?.show();
  const window = mainWindow ?? createWindow();
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  if (!window.isFocused()) window.focus();
  return window;
}

function assertTrustedSender(url: string): void {
  if (url.startsWith('file:') || url.startsWith('http://127.0.0.1:5173')) return;
  throw new Error('Untrusted renderer request.');
}

function registerHandlers(): void {
  const handle = <T>(channel: string, action: () => Promise<T>) => {
    ipcMain.handle(channel, (event) => {
      assertTrustedSender(event.senderFrame?.url ?? '');
      return action();
    });
  };
  handle('kloda:get-draft', () => runtime.getDraft());
  handle('kloda:get-progress', () => runtime.getProgress());
  handle('kloda:pick-sources', () => runtime.pickSources());
  ipcMain.handle('kloda:remove-source', (event, id: unknown) => {
    assertTrustedSender(event.senderFrame?.url ?? '');
    if (typeof id !== 'string' || id.length === 0) throw new Error('Invalid source identifier.');
    return runtime.removeSource(id);
  });
  handle('kloda:clear-storage', () => runtime.clearStorage());
  ipcMain.handle('kloda:open-external', (event, url: unknown) => {
    assertTrustedSender(event.senderFrame?.url ?? '');
    if (!isAllowedExternalUrl(url)) throw new Error('Blocked external URL.');
    return shell.openExternal(url);
  });
  ipcMain.handle('kloda:save-schedule', (event, intervalHours: unknown, localTime: unknown) => {
    assertTrustedSender(event.senderFrame?.url ?? '');
    if ((intervalHours !== 12 && intervalHours !== 24) || typeof localTime !== 'string') throw new Error('Invalid schedule payload.');
    return runtime.saveSchedule(intervalHours, localTime).then(() => runtime.getSchedule()).then((schedule) => scheduler.schedule(schedule));
  });
  ipcMain.handle('kloda:save-storage', (event, storage: unknown) => {
    assertTrustedSender(event.senderFrame?.url ?? '');
    if (!isStorageForm(storage)) throw new Error('Invalid storage payload.');
    return runtime.saveStorage(storage);
  });
  handle('kloda:test-storage', () => storageTestReply(() => runtime.testStorage()));
  handle('kloda:start-sync', () => runtime.startSync());
}

function isStorageForm(value: unknown): value is { endpoint: string; password: string; targetPath: string; username: string } {
  if (!value || typeof value !== 'object') return false;
  const storage = value as Record<string, unknown>;
  return ['endpoint', 'password', 'targetPath', 'username'].every((key) => typeof storage[key] === 'string');
}

// Do not suspend Electron's ESM entrypoint on ready: entry loading precedes ready.
void app.whenReady().then(async () => {
  if (!primaryInstance) return;
  const nativeLifecycle = loadNativeLifecycle();
  const unsupported = detectUnsupportedEnvironment({
    platform: process.platform,
    arch: process.arch,
    isWindowsDomainJoined: () => nativeLifecycle?.isWindowsDomainJoined?.() === true,
  });
  if (unsupported) {
    const copy = unsupportedEnvironmentCopy(unsupported, app.getLocale());
    dialog.showMessageBoxSync({
      type: 'warning',
      title: copy.title,
      message: copy.message,
      detail: copy.detail,
      buttons: [copy.okLabel],
      noLink: true,
    });
    app.exit(0);
    return;
  }
  if (process.platform === 'win32') {
    nativeLifecycle?.registerWindowsRestart?.();
  }
  restoreSecurityBookmarks(app);
  const sqliteBinding = fileURLToPath(new URL('../native/better_sqlite3.node', import.meta.url));
  const journal = new DesktopSyncJournal(join(app.getPath('userData'), 'sync.sqlite'), sqliteBinding);
  runtime = new DesktopSyncRuntime(journal, () => mainWindow);
  scheduler = new ElectronScheduleAdapter(async () => { await runtime.startScheduledSync(); }, journal);
  const autostart = new DesktopAutostart({ app, registrationId: profile.applicationId });
  loginLaunch = journal.getAutostartChoice() === true && autostart.status().enabled &&
    (process.argv.includes(backgroundLaunchArgument) ||
      (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin));
  background = new DesktopBackground({
    window: () => mainWindow, showWindow, runtime, journal, autostart,
    receiverStatus, closeReceiver: closeNativePairing, stopSchedule: () => scheduler.cancel(),
    iconPath: fileURLToPath(new URL(process.platform === 'darwin' ? '../renderer/tray-logo.png' : '../renderer/tray-logo-win.png', import.meta.url)),
  });
  background.start();
  runtime.resumeRetries();
  scheduler.schedule(await runtime.getSchedule());
  powerMonitor.on('resume', () => scheduler.resume());
  registerHandlers();
  registerWebDavHandlers(runtime, () => mainWindow);
  registerPairingHandlers(() => mainWindow);
  createWindow();
  // Receiver startup uses the existing native custody/storage gates, never a software fallback.
  setDesktopRemoteEnabled(journal.getRemotePcAccess());
  void startNativeReceiver().catch(() => undefined).finally(() => { void background.refresh(); });

  app.on('second-instance', showWindow);
  app.on('activate', showWindow);
  app.on('will-quit', () => { releaseSecurityBookmarks(); });

}).catch(() => {
  console.error('Kloda startup failed.');
  app.exit(1);
});
