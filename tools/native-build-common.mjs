import { spawnSync } from 'node:child_process';
import { accessSync, constants, copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const crate = join(root, 'packages/pairing-native');
export const workspaceManifest = join(root, 'Cargo.toml');
export const targetDirectory = join(root, 'target');
// Bare versions follow rustup's default host, which may be GNU on Windows.
export const rustToolchain = process.platform === 'win32'
  ? `1.99.0-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-pc-windows-msvc`
  : '1.99.0';

const NON_SIGNALING_HOSTS = new Set([
  'docs.rs',
  'android.googlesource.com',
  'github.com',
  'www.rust-lang.org',
  'crates.io',
]);

export function validateSignalingUrl({ required = false } = {}) {
  const url = process.env.KLODA_REMOTE_SIGNALING_URL?.trim() ?? '';
  if (!url) {
    if (required) {
      throw new Error(
        'Missing KLODA_REMOTE_SIGNALING_URL. Run via: doppler run --project kloda --config dev_personal -- <command> '
        + '(or set KLODA_REMOTE_SIGNALING_URL; pass KLODA_ALLOW_EMPTY_SIGNALING=1 only for offline/LAN-only builds).',
      );
    }
    console.warn('[WARN] KLODA_REMOTE_SIGNALING_URL is not set — Remote PC Access / cellular fallback will be disabled in this build.');
    return '';
  }
  if (!/^https:\/\/[^\s/]+/.test(url)) {
    throw new Error('Invalid KLODA_REMOTE_SIGNALING_URL: expected an https:// URL.');
  }
  return url;
}

export function assertBinaryHasSignalingUrl(filePath, label = filePath) {
  if (process.env.KLODA_ALLOW_EMPTY_SIGNALING === '1') return;
  const bytes = readFileSync(filePath);
  const expected = process.env.KLODA_REMOTE_SIGNALING_URL?.trim().replace(/\/+$/, '') ?? '';
  if (expected) {
    if (!bytes.includes(Buffer.from(expected, 'utf8'))) {
      throw new Error(`${label} is missing the expected KLODA_REMOTE_SIGNALING_URL.`);
    }
    return;
  }
  const matches = bytes.toString('latin1').match(/https:\/\/[a-zA-Z0-9._-]+/g) ?? [];
  const hasSignalingHost = matches.some((match) => {
    const host = match.slice('https://'.length).toLowerCase();
    return host.includes('.') && !NON_SIGNALING_HOSTS.has(host);
  });
  if (!hasSignalingHost) {
    throw new Error(`${label} appears to have an empty KLODA_REMOTE_SIGNALING_URL. Rebuild with Doppler.`);
  }
}

export function requireFile(path, executable = false) {
  try { accessSync(path, executable ? constants.X_OK : constants.R_OK); }
  catch { throw new Error(`Missing or inaccessible ${executable ? 'tool' : 'file'}: ${path}`); }
  return path;
}

export function buildCargo(args, environment = {}, manifestPath = workspaceManifest) {
  const selected = spawnSync('rustup', ['which', '--toolchain', rustToolchain, 'rustc'], { encoding: 'utf8' });
  if (selected.error || selected.status !== 0) throw new Error(`Unable to locate Rust ${rustToolchain} compiler.`);
  const compiler = requireFile(selected.stdout.trim(), true);
  const result = spawnSync('rustup', [
    'run', rustToolchain, 'cargo', 'build', '--locked', '--release',
    '--manifest-path', manifestPath,
    '--target-dir', targetDirectory, '--no-default-features', ...args,
  ], { cwd: root, env: { ...process.env, ...environment, RUSTC: compiler }, stdio: 'inherit' });
  if (result.error) throw new Error(`Unable to run Cargo: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`Cargo failed (${result.signal ?? result.status}). No native artifact packaged.`);
}

export function packageLibrary(source, destination) {
  requireFile(source);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(source, destination);
}
