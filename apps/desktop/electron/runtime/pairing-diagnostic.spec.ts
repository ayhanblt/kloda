// @vitest-environment node
import { EventEmitter } from 'node:events';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const boundary = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  open: vi.fn(),
  lastStartupDiagnostic: vi.fn(),
  close: vi.fn(),
  suspend: vi.fn(),
  receiver: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: () => '/unused-native-fixture', getVersion: () => '1.0.1' },
  ipcMain: { handle: (name: string, callback: (...args: unknown[]) => unknown) => boundary.handlers.set(name, callback) },
  dialog: { showOpenDialog: vi.fn(), showMessageBox: vi.fn() },
}));
vi.mock('node:module', async (actual) => ({
  ...await actual<typeof import('node:module')>(),
  createRequire: () => () => ({
    openPairing: boundary.open,
    lastStartupDiagnostic: boundary.lastStartupDiagnostic,
  }),
}));

let runtime: typeof import('./pairing.js');
let event: IpcMainInvokeEvent;

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  boundary.handlers.clear();
  vi.stubEnv('VITE_DEV_SERVER_URL', 'http://127.0.0.1:5173/');
  const frame = { url: 'http://127.0.0.1:5173/' };
  const contents = Object.assign(new EventEmitter(), { mainFrame: frame });
  const window = Object.assign(new EventEmitter(), {
    webContents: contents, isDestroyed: () => false, isVisible: () => true,
    isMinimized: () => false, isFocused: () => true,
  }) as unknown as BrowserWindow;
  event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent;
  boundary.close.mockResolvedValue('{}');
  boundary.suspend.mockResolvedValue('{}');
  boundary.receiver.mockResolvedValue('{"available":true,"activeTransfers":0}');
  runtime = await import('./pairing.js');
  runtime.bindPairingWindow(window);
  runtime.registerPairingHandlers(() => window);
});

afterEach(async () => {
  await runtime.closeNativePairing();
  vi.unstubAllEnvs();
});

it('captures allowlisted startup diagnostic on openPairing failure and clears it after recovery', async () => {
  const diag = 'KLODA_STARTUP stage=Storage operation=Some(OpenDir) code=storage_failure win32=Some(32)';
  boundary.open.mockRejectedValueOnce(Object.assign(new Error('storage_failure'), { code: 'storage_failure' }));
  boundary.lastStartupDiagnostic.mockReturnValueOnce(diag);

  await expect(runtime.startNativeReceiver()).rejects.toThrow('storage_failure');
  expect(await runtime.receiverStatus()).toEqual({
    available: false, activeTransfers: 0, errorCode: 'storage_failure', diagnostic: diag,
  });
  expect(await boundary.handlers.get('kloda:pairing:diagnostic')!(event)).toEqual({
    ok: true,
    value: {
      appVersion: '1.0.1',
      platform: process.platform,
      arch: process.arch,
      errorCode: 'storage_failure',
      diagnostic: diag,
    },
  });

  boundary.open.mockResolvedValueOnce({
    close: boundary.close, suspendPairing: boundary.suspend, receiverStatus: boundary.receiver,
  });
  await runtime.startNativeReceiver();
  expect(await boundary.handlers.get('kloda:pairing:diagnostic')!(event)).toEqual({
    ok: true,
    value: { appVersion: '1.0.1', platform: process.platform, arch: process.arch },
  });
});

it('drops unsafe diagnostic strings containing paths or PII and rejects foreign frames', async () => {
  boundary.open.mockRejectedValueOnce(Object.assign(new Error('storage_failure'), { code: 'storage_failure' }));
  boundary.lastStartupDiagnostic.mockReturnValueOnce('KLODA_STARTUP path=C:\\Users\\Alice\\pairing');

  await expect(runtime.startNativeReceiver()).rejects.toThrow('storage_failure');
  expect(await runtime.receiverStatus()).toEqual({
    available: false, activeTransfers: 0, errorCode: 'storage_failure',
  });
  expect(await boundary.handlers.get('kloda:pairing:diagnostic')!(event)).toEqual({
    ok: true,
    value: { appVersion: '1.0.1', platform: process.platform, arch: process.arch, errorCode: 'storage_failure' },
  });

  const foreign = { ...event, senderFrame: { url: 'https://evil.example/' } };
  expect(await boundary.handlers.get('kloda:pairing:diagnostic')!(foreign)).toEqual({
    ok: false, code: 'candidate_stale',
  });
});
