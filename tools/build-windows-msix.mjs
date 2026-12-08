import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const desktop = join(root, 'apps/desktop');
const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'));
const stageOnly = process.argv.includes('--stage-only');

const winReleaseDir = join(desktop, 'dist/release/win32/Kloda');
assert(
  existsSync(join(winReleaseDir, 'Kloda.exe')),
  `Missing staged Windows release at ${winReleaseDir}. Run "npm run package:release --workspace @kloda/desktop" on Windows first.`,
);

const rawVersion = (process.env.KLODA_MSIX_VERSION || `${pkg.version}.0`).trim();
assert(/^\d+\.\d+\.\d+\.\d+$/.test(rawVersion), `MSIX version must have 4 numeric parts (got "${rawVersion}").`);

const packageName = (process.env.KLODA_MSIX_PACKAGE_NAME || (stageOnly ? 'Kloda.Placeholder' : '')).trim();
const publisher = (process.env.KLODA_MSIX_PUBLISHER || (stageOnly ? 'CN=PLACEHOLDER' : '')).trim();
const publisherDisplayName = (process.env.KLODA_MSIX_PUBLISHER_DISPLAY_NAME || 'Kloda').trim();
const displayName = (process.env.KLODA_MSIX_DISPLAY_NAME || 'Kloda').trim();

if (!stageOnly) {
  assert(
    packageName.length > 0 && publisher.startsWith('CN='),
    'Missing KLODA_MSIX_PACKAGE_NAME or KLODA_MSIX_PUBLISHER (CN=...). Run via Doppler (`doppler run -- npm run package:msix --workspace @kloda/desktop`) or configure GitHub Variables (`MSIX_PACKAGE_NAME`, `MSIX_PUBLISHER`).',
  );
}

const escapeXml = (value) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');

const stageDir = join(desktop, 'dist/release/win32/msix-stage');
rmSync(stageDir, { recursive: true, force: true });
mkdirSync(join(stageDir, 'Assets'), { recursive: true });

const template = readFileSync(join(desktop, 'build/msix/AppxManifest.xml'), 'utf8');
const manifest = template
  .replaceAll('@PACKAGE_NAME@', escapeXml(packageName))
  .replaceAll('@PUBLISHER@', escapeXml(publisher))
  .replaceAll('@PUBLISHER_DISPLAY_NAME@', escapeXml(publisherDisplayName))
  .replaceAll('@DISPLAY_NAME@', escapeXml(displayName))
  .replaceAll('@VERSION@', escapeXml(rawVersion));
writeFileSync(join(stageDir, 'AppxManifest.xml'), manifest);

cpSync(join(desktop, 'build/msix/assets'), join(stageDir, 'Assets'), { recursive: true });
cpSync(winReleaseDir, join(stageDir, 'Kloda'), { recursive: true });

const outMsix = join(desktop, `dist/release/win32/Kloda-${rawVersion}-windows-x64-store.msix`);
console.log(`DESKTOP_WIN32_MSIX_STAGED ${stageDir}`);

if (stageOnly || process.platform !== 'win32') {
  console.log(`MSIX staging complete. Run makeappx.exe on Windows to pack: ${outMsix}`);
  process.exit(0);
}

function findMakeAppx() {
  try {
    const found = execFileSync('where.exe', ['makeappx.exe'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    if (found) return found;
  } catch {
    // Fallback to Windows Kits standard installation directory.
  }
  const kitsBin = 'C:\\Program Files (x86)\\Windows Kits\\10\\bin';
  if (!existsSync(kitsBin)) return null;
  const versions = readdirSync(kitsBin, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d+\./.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .reverse();
  for (const version of versions) {
    const candidate = join(kitsBin, version, 'x64', 'makeappx.exe');
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

const makeappx = findMakeAppx();
if (!makeappx) {
  throw new Error('Windows SDK makeappx.exe not found in PATH or Windows Kits 10.');
}

execFileSync(makeappx, ['pack', '/d', stageDir, '/p', outMsix, '/o'], { stdio: 'inherit' });
console.log(`DESKTOP_WIN32_MSIX_PACKED ${outMsix}`);
