import { app, dialog, ipcMain, Menu, nativeImage, Tray, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';

import type { DesktopAutostart } from './autostart.js';
import type { DesktopSyncJournal } from './journal.js';
import { setDesktopRemoteEnabled } from './pairing.js';
import type { DesktopSyncRuntime } from './runtime.js';

interface ReceiverState { available: boolean; activeTransfers: number; remoteAvailable?: boolean; remoteTransfers?: number; errorCode?: string; diagnostic?: string }
interface BackgroundOptions {
  showWindow(): BrowserWindow;
  window(): BrowserWindow | null;
  receiverStatus(): Promise<ReceiverState>;
  closeReceiver(): Promise<void>;
  stopSchedule(): void;
  runtime: DesktopSyncRuntime;
  journal: DesktopSyncJournal;
  autostart: DesktopAutostart;
  iconPath: string;
  platform?: NodeJS.Platform;
}

export class DesktopBackground {
  private tray: Tray | undefined;
  private linuxControlVerified = false;
  private timer: NodeJS.Timeout | undefined;
  private polling: Promise<void> | undefined;
  private quitPrompt: Promise<void> | undefined;
  private quitResolver: ((confirmed: boolean) => void) | undefined;
  private systemQuit: Promise<void> | undefined;
  private quitting = false;
  private quitComplete = false;
  private shutdownError = false;
  private readonly platform: NodeJS.Platform;
  private receiver: ReceiverState = { available: false, activeTransfers: 0 };
  private backup = { active: false, failed: false };
  private badge: boolean | undefined;

  constructor(private readonly options: BackgroundOptions) { this.platform = options.platform ?? process.platform; }

  start(): void {
    try {
      const image = nativeImage.createFromPath(this.options.iconPath).resize({ height: 18 });
      if (image.isEmpty()) throw new Error('Tray image unavailable');
      if (this.platform === 'darwin' && typeof image.setTemplateImage === 'function') image.setTemplateImage(true);
      this.tray = new Tray(image);
      this.tray.on('click', () => { this.linuxControlVerified = true; this.options.showWindow(); });
      this.tray.on('right-click', () => { this.linuxControlVerified = true; });
    } catch { this.tray = undefined; }
    const quit = () => app.quit();
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: 'Kloda', submenu: [
        { label: 'Kloda’yı aç', click: () => this.options.showWindow() },
        { label: 'Ayarlar ve durum', click: () => this.options.showWindow() },
        { type: 'separator' },
        { label: 'Kloda’dan çık', accelerator: 'CommandOrControl+Q', click: quit },
      ] },
      { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    ]));
    app.on('before-quit', (event) => {
      if (this.quitComplete) return;
      event.preventDefault();
      if (!this.quitPrompt) this.quitPrompt = this.confirmQuit().finally(() => { this.quitPrompt = undefined; });
    });
    this.registerHandlers();
    void this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, 1500);
  }

  attach(window: BrowserWindow): void {
    window.on('show', () => {
      if (this.platform === 'darwin') void app.dock?.show();
    });
    window.on('close', (event) => {
      if (this.quitting) return;
      event.preventDefault();
      if (this.canHide()) {
        window.hide();
        if (this.platform === 'darwin') app.dock?.hide();
      } else {
        this.options.showWindow();
      }
    });
    window.on('query-session-end', () => {
      // Allow Windows / Microsoft Store updates to close the app without a modal prompt.
    });
    window.on('session-end', () => {
      void this.forceSystemQuit();
    });
  }

  canHide(): boolean {
    return Boolean(this.tray && !this.tray.isDestroyed() &&
      (this.platform !== 'linux' || this.linuxControlVerified));
  }

  snapshot() {
    return {
      receiver: this.receiver, backup: this.backup,
      autostart: this.options.autostart.status(),
      autostartChoice: this.options.journal.getAutostartChoice() ?? null,
      canHide: this.canHide(),
      environmentLimited: !this.canHide(),
      shutdownError: this.shutdownError,
      remotePcAccessEnabled: this.options.journal.getRemotePcAccess?.() ?? true,
      appVersion: app.getVersion(),
    };
  }

  refresh(): Promise<void> {
    if (this.polling) return this.polling;
    if (this.quitting) return Promise.resolve();
    this.polling = (async () => {
      try { this.receiver = await this.options.receiverStatus(); }
      catch { this.receiver = { available: false, activeTransfers: 0, errorCode: 'outcome_unknown' }; }
      try { this.backup = this.options.runtime.getBackgroundState(); }
      catch { this.backup = { active: false, failed: true }; }
      if (!this.quitting) this.updateTray();
      if (!this.canHide()) {
        const window = this.options.window();
        if (window && !window.isDestroyed() && !window.isVisible()) this.options.showWindow();
      }
    })().finally(() => { this.polling = undefined; });
    return this.polling;
  }

  private updateTray(): void {
    if (!this.tray || this.tray.isDestroyed()) return;
    const error = Boolean(this.receiver.errorCode || this.backup.failed || this.shutdownError);
    if (this.badge !== error) {
      const image = nativeImage.createFromPath(this.options.iconPath).resize({ width: 18, height: 18 });
      if (this.platform === 'darwin' && typeof image.setTemplateImage === 'function') image.setTemplateImage(!error);
      if (error) {
        const bitmap = image.toBitmap();
        if (this.platform === 'darwin') {
          for (let offset = 0; offset < bitmap.length; offset += 4) {
            if (bitmap[offset + 3]! > 0) {
              bitmap[offset] = 255;
              bitmap[offset + 1] = 255;
              bitmap[offset + 2] = 255;
            }
          }
        }
        // BGRA pixels: crisp circular status dot at bottom-right instead of obstructing half the icon.
        for (let y = 11; y < 18; y += 1) for (let x = 11; x < 18; x += 1) {
          const dist2 = (x - 14.5) ** 2 + (y - 14.5) ** 2;
          if (dist2 <= 2.75 ** 2) {
            const offset = (y * 18 + x) * 4;
            bitmap.set([58, 69, 210, 255], offset);
          }
        }
        this.tray.setImage(nativeImage.createFromBitmap(bitmap, { width: 18, height: 18 }));
      } else this.tray.setImage(image);
      this.badge = error;
    }
    const receiver = this.receiver.errorCode ? `Alıcı: ${this.errorText(this.receiver.errorCode)}`
      : this.receiver.available ? 'Alıcı dinliyor (erişilebilirlik garantisi değil)' : 'Alıcı durumu doğrulanmadı';
    const totalTransfers = this.receiver.activeTransfers + (this.receiver.remoteTransfers ?? 0);
    const backup = this.backup.active || totalTransfers > 0 ? 'Etkin yedekleme/bağlantı var'
      : this.backup.failed ? 'Son WebDAV yedeklemesi tamamlanmadı' : 'Etkin yedekleme yok';
    this.tray.setToolTip(`${error ? '! ' : ''}Kloda — ${receiver} — ${backup}`);
    this.tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Kloda’yı aç', click: () => { this.linuxControlVerified = true; this.options.showWindow(); } },
      { label: receiver, enabled: false }, { label: backup, enabled: false },
      { label: error ? 'Hata ayrıntıları ve ayarlar' : 'Durum ve ayarlar', click: () => this.options.showWindow() },
      { type: 'separator' }, { label: 'Kloda’dan çık', click: () => app.quit() },
    ]));
  }

  private errorText(code: string): string {
    const errors: Record<string, string> = {
      native_unsupported: 'bu platformda yerel alıcı desteklenmiyor', identity_unavailable: 'cihaz kimliği kullanılamıyor',
      storage_failure: 'yerel kayıt deposu kullanılamıyor', continuity_lost: 'kurulum sürekliliği doğrulanamadı',
      lan_unavailable: 'doğrudan yerel ağ kullanılamıyor', backup_full: 'yedekleme diski veya kota dolu',
      backup_unavailable: 'yedekleme klasörü kullanılamıyor', backup_permission_denied: 'klasör erişimi reddedildi',
      backup_busy: 'yedekleme klasörü kilitli', backup_scope_changed: 'onaylanan klasör değişti',
      acl_busy: 'izin deposu meşgul', acl_unavailable: 'izin deposu kullanılamıyor',
      cellular_disabled: 'mobil veri yedeklemesi kapalı', remote_unavailable: 'uzaktan bağlantı kullanılamıyor',
      turn_quota_exceeded: 'aylık uzaktan aktarım sınırı doldu',
    };
    return errors[code] ?? 'yerel alıcı hatası; ayrıntılar için pencereyi açın';
  }

  private async confirmQuit(): Promise<void> {
    try {
      await this.refresh();
      const window = this.options.showWindow();
      const active = this.backup.active || this.receiver.activeTransfers > 0 || (this.receiver.remoteTransfers ?? 0) > 0;
      const confirmed = await this.askQuitConfirmation(window, active);
      if (!confirmed) return;
      this.quitting = true;
      this.options.stopSchedule();
      this.options.runtime.prepareToQuit();
      await this.options.closeReceiver();
      clearInterval(this.timer);
      this.tray?.destroy();
      this.quitComplete = true;
      app.quit();
    } catch {
      this.quitting = false;
      this.shutdownError = true;
      this.options.showWindow();
      this.updateTray();
    }
  }

  private async askQuitConfirmation(window: BrowserWindow, active: boolean): Promise<boolean> {
    if (!window.isDestroyed() && typeof window.webContents?.send === 'function') {
      return new Promise<boolean>((resolve) => {
        this.quitResolver = resolve;
        window.webContents.send('kloda:background:quit-prompt', { active });
      });
    }
    const answer = await dialog.showMessageBox(window, {
      type: 'warning', title: 'Kloda’dan çık',
      message: 'Kloda’dan çıkarsanız bu bilgisayara yedekleme yapılamaz. Yedeklemelerin devam etmesi için Kloda’yı yeniden açmanız gerekir.',
      detail: active ? 'Etkin aktarım veya devam eden yedekleme işlemi kesilecek. Tamamlanmamış işler tamamlandı gösterilmeyecek; kurtarma kayıtları korunacak.'
        : 'Tamamlanmamış işler ve kurtarma kayıtları korunur. Bilgisayar uyurken veya kapalıyken aktarım garantisi yoktur.',
      buttons: ['Vazgeç', 'Çık'], defaultId: 0, cancelId: 0, noLink: true,
    });
    return answer.response === 1;
  }

  private forceSystemQuit(): Promise<void> {
    if (this.systemQuit) return this.systemQuit;
    this.systemQuit = (async () => {
      this.quitting = true;
      this.quitComplete = true;
      this.options.stopSchedule();
      this.options.runtime.prepareToQuit();
      clearInterval(this.timer);
      this.tray?.destroy();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          this.options.closeReceiver().catch(() => undefined),
          new Promise<void>((resolve) => { timeout = setTimeout(resolve, 3000); }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
        app.exit(0);
      }
    })();
    return this.systemQuit;
  }

  private trusted(event: IpcMainInvokeEvent, active = false): void {
    const window = this.options.window();
    if (!window || window.isDestroyed() || event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      (active && (!window.isVisible() || window.isMinimized() || !window.isFocused()))) throw new Error('Untrusted desktop settings request');
    const actual = new URL(event.senderFrame.url);
    const expected = process.env.VITE_DEV_SERVER_URL ? new URL(process.env.VITE_DEV_SERVER_URL)
      : new URL('../../renderer/index.html', import.meta.url);
    if (actual.protocol !== expected.protocol || actual.origin !== expected.origin || actual.pathname !== expected.pathname ||
      actual.search !== expected.search) throw new Error('Untrusted desktop settings request');
  }

  private registerHandlers(): void {
    ipcMain.handle('kloda:background:status', async (event) => {
      this.trusted(event); await this.refresh(); return this.snapshot();
    });
    ipcMain.handle('kloda:background:autostart', (event, enabled: unknown) => {
      this.trusted(event, true);
      if (typeof enabled !== 'boolean') throw new Error('Invalid login-start choice');
      this.options.autostart.setEnabled(enabled);
      this.options.journal.saveAutostartChoice(enabled);
      return this.snapshot();
    });
    ipcMain.handle('kloda:background:remote-pc-access', (event, enabled: unknown) => {
      this.trusted(event, true);
      if (typeof enabled !== 'boolean') throw new Error('Invalid remote-pc-access choice');
      this.options.journal.saveRemotePcAccess?.(enabled);
      setDesktopRemoteEnabled(enabled);
      return this.snapshot();
    });
    ipcMain.handle('kloda:background:quit', (event) => { this.trusted(event, true); app.quit(); });
    ipcMain.handle('kloda:background:confirm-quit', (event, confirmed: unknown) => {
      this.trusted(event, true);
      if (typeof confirmed !== 'boolean') throw new Error('Invalid quit confirmation');
      const resolve = this.quitResolver;
      this.quitResolver = undefined;
      resolve?.(confirmed);
    });
  }
}
