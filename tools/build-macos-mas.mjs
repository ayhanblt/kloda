import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  throw new Error('Mac App Store packaging must run on macOS.');
}

const root = fileURLToPath(new URL('../', import.meta.url));
const desktop = join(root, 'apps/desktop');
const require = createRequire(import.meta.url);
const unsigned = process.argv.includes('--unsigned');
const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'));
const electronPkg = JSON.parse(readFileSync(require.resolve('electron/package.json'), 'utf8'));
const electronVersion = electronPkg.version;
const arch = (process.env.KLODA_MAS_ARCH || process.arch).trim();
assert(arch === 'arm64' || arch === 'x64', `Unsupported MAS architecture: ${arch}`);

for (const rel of [
  'dist/main/main.js',
  'dist/renderer/index.html',
  'dist/native/kloda_pairing.node',
  'dist/native/better_sqlite3.node',
]) {
  assert(existsSync(join(desktop, rel)), `Missing compiled desktop artifact: apps/desktop/${rel}. Run npm run build --workspace @kloda/desktop first.`);
}
const noticesPath = join(root, 'THIRD_PARTY_NOTICES.md');
assert(existsSync(noticesPath), 'Missing root THIRD_PARTY_NOTICES.md.');

const runtimeFiles = {
  'better-sqlite3': ['package.json', 'lib'],
  bindings: ['package.json', 'bindings.js'],
  'file-uri-to-path': ['package.json', 'index.js'],
  '@kloda/sync-core': ['package.json', 'dist'],
};

function resolveMasElectronApp() {
  const custom = process.env.KLODA_MAS_ELECTRON_APP?.trim();
  if (custom) {
    const resolved = resolve(custom);
    assert(existsSync(resolved), `KLODA_MAS_ELECTRON_APP not found: ${resolved}`);
    return resolved;
  }
  const cacheDir = join(desktop, 'dist/cache', `electron-mas-${electronVersion}-${arch}`);
  const cachedApp = join(cacheDir, 'Electron.app');
  if (existsSync(cachedApp)) return cachedApp;
  mkdirSync(cacheDir, { recursive: true });
  const zipPath = join(cacheDir, `electron-v${electronVersion}-mas-${arch}.zip`);
  const url = `https://github.com/electron/electron/releases/download/v${electronVersion}/electron-v${electronVersion}-mas-${arch}.zip`;
  console.log(`Downloading MAS Electron binary: ${url}`);
  execFileSync('/usr/bin/curl', ['-fSL', url, '-o', zipPath], { stdio: 'inherit' });
  execFileSync('/usr/bin/ditto', ['-x', '-k', zipPath, cacheDir], { stdio: 'inherit' });
  assert(existsSync(cachedApp), `Expected Electron.app after extracting ${zipPath}`);
  return cachedApp;
}

function setPlistValue(plistPath, key, type, value) {
  try {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plistPath], { stdio: 'pipe' });
  } catch {
    execFileSync('/usr/libexec/PlistBuddy', ['-c', `Add :${key} ${type} ${value}`, plistPath], { stdio: 'inherit' });
  }
}

const electronSource = resolveMasElectronApp();
const output = join(desktop, 'dist/release/mas');
const app = join(output, 'Kloda.app');
rmSync(app, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
cpSync(electronSource, app, { recursive: true, verbatimSymlinks: true });

const resources = join(app, 'Contents/Resources');
rmSync(join(resources, 'default_app.asar'), { force: true });
rmSync(join(resources, 'electron.icns'), { force: true });
cpSync(join(desktop, 'build/icon.icns'), join(resources, 'Kloda.icns'));

const appSource = join(resources, 'app');
mkdirSync(join(appSource, 'dist'), { recursive: true });
writeFileSync(
  join(appSource, 'package.json'),
  JSON.stringify(
    {
      name: pkg.name,
      private: true,
      version: pkg.version,
      type: pkg.type,
      main: pkg.main,
      productName: pkg.productName,
      klodaDesktop: { profile: 'production', applicationId: 'com.kloda.desktop' },
      dependencies: pkg.dependencies,
    },
    null,
    2,
  ) + '\n',
);
for (const folder of ['main', 'native', 'renderer']) {
  cpSync(join(desktop, 'dist', folder), join(appSource, 'dist', folder), { recursive: true });
}
execFileSync(
  process.execPath,
  [join(root, 'tools/build-native-desktop.mjs'), '--production', '--out', join(appSource, 'dist/native/kloda_pairing.node')],
  { stdio: 'inherit' },
);
for (const [name, files] of Object.entries(runtimeFiles)) {
  const destination = join(appSource, 'node_modules', name);
  mkdirSync(destination, { recursive: true });
  for (const file of files) {
    cpSync(join(root, 'node_modules', name, file), join(destination, file), { recursive: true });
  }
}
cpSync(noticesPath, join(resources, 'THIRD_PARTY_NOTICES.md'));
if (existsSync(join(root, 'LICENSE'))) cpSync(join(root, 'LICENSE'), join(resources, 'LICENSE'));
if (existsSync(join(root, 'NOTICE'))) cpSync(join(root, 'NOTICE'), join(resources, 'NOTICE'));

renameSync(join(app, 'Contents/MacOS/Electron'), join(app, 'Contents/MacOS/Kloda'));
for (const [suffix, bundleId] of [
  ['', 'com.kloda.desktop.helper'],
  [' (GPU)', 'com.kloda.desktop.helper.gpu'],
  [' (Plugin)', 'com.kloda.desktop.helper.plugin'],
  [' (Renderer)', 'com.kloda.desktop.helper.renderer'],
]) {
  const helperOld = join(app, `Contents/Frameworks/Electron Helper${suffix}.app`);
  const helperNew = join(app, `Contents/Frameworks/Kloda Helper${suffix}.app`);
  if (existsSync(helperOld)) {
    renameSync(helperOld, helperNew);
    renameSync(join(helperNew, `Contents/MacOS/Electron Helper${suffix}`), join(helperNew, `Contents/MacOS/Kloda Helper${suffix}`));
    const helperPlist = join(helperNew, 'Contents/Info.plist');
    setPlistValue(helperPlist, 'CFBundleExecutable', 'string', `Kloda Helper${suffix}`);
    setPlistValue(helperPlist, 'CFBundleName', 'string', `Kloda Helper${suffix}`);
    setPlistValue(helperPlist, 'CFBundleIdentifier', 'string', bundleId);
  }
}

const team = process.env.KLODA_MAS_TEAM_ID?.trim();
const buildNumber = (process.env.KLODA_MAS_BUILD_NUMBER || '1').trim();
const infoPlist = join(app, 'Contents/Info.plist');
for (const [key, type, value] of [
  ['CFBundleIdentifier', 'string', 'com.kloda.desktop'],
  ['CFBundleExecutable', 'string', 'Kloda'],
  ['CFBundleIconFile', 'string', 'Kloda.icns'],
  ['CFBundleName', 'string', 'Kloda'],
  ['CFBundleDisplayName', 'string', 'Kloda: Secure Photos & Sync'],
  ['CFBundleShortVersionString', 'string', pkg.version],
  ['CFBundleVersion', 'string', buildNumber],
  ['LSApplicationCategoryType', 'string', 'public.app-category.utilities'],
  ['ITSAppUsesNonExemptEncryption', 'bool', 'false'],
  ['NSLocalNetworkUsageDescription', 'string', 'Kloda connects to your phone on your local network for pairing and backup.'],
]) {
  setPlistValue(infoPlist, key, type, value);
}
if (team) setPlistValue(infoPlist, 'ElectronTeamID', 'string', team);

const appIdentity = process.env.KLODA_MAS_APP_SIGN_IDENTITY?.trim();
if (unsigned && !appIdentity) {
  console.log(`DESKTOP_MACOS_MAS_STAGED_UNSIGNED ${app}`);
  process.exit(0);
}

const installerIdentity = process.env.KLODA_MAS_INSTALLER_SIGN_IDENTITY?.trim();
const profilePath = process.env.KLODA_MAS_PROFILE ? resolve(process.env.KLODA_MAS_PROFILE) : null;
if (!team || !appIdentity || !installerIdentity || !profilePath || !existsSync(profilePath)) {
  throw new Error(
    'Mac App Store signing requires KLODA_MAS_TEAM_ID, KLODA_MAS_PROFILE (.provisionprofile), KLODA_MAS_APP_SIGN_IDENTITY, and KLODA_MAS_INSTALLER_SIGN_IDENTITY (or pass --unsigned).',
  );
}

cpSync(profilePath, join(app, 'Contents/embedded.provisionprofile'));
const inheritRights = join(desktop, 'build/macos-mas-inherit.entitlements.plist');
const mainRights = join(output, 'mas.entitlements');
const template = readFileSync(join(desktop, 'build/macos-mas.entitlements.plist'), 'utf8');
writeFileSync(
  mainRights,
  template.replaceAll('@APP_IDENTIFIER@', `${team}.com.kloda.desktop`).replaceAll('@TEAM@', team),
);

function isMachO(path) {
  const fd = openSync(path, 'r');
  try {
    const header = Buffer.alloc(4);
    return readSync(fd, header, 0, 4, 0) === 4 && ['cffaedfe', 'feedfacf', 'cafebabe', 'bebafeca'].includes(header.toString('hex'));
  } finally {
    closeSync(fd);
  }
}
function signingObjects(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) return [];
    if (entry.isDirectory()) return [...signingObjects(path), ...(/\.(app|framework)$/.test(entry.name) ? [path] : [])];
    return /\.(dylib|node)$/.test(entry.name) || (entry.isFile() && isMachO(path)) ? [path] : [];
  });
}

for (const target of signingObjects(join(app, 'Contents'))) {
  execFileSync('/usr/bin/codesign', ['--force', '--sign', appIdentity, '--timestamp', '--entitlements', inheritRights, target], { stdio: 'inherit' });
}
execFileSync('/usr/bin/codesign', ['--force', '--sign', appIdentity, '--timestamp', '--entitlements', mainRights, app], { stdio: 'inherit' });
execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });

const outPkg = join(output, `Kloda-${pkg.version}-mas-${arch}.pkg`);
rmSync(outPkg, { force: true });
execFileSync('/usr/bin/productbuild', ['--component', app, '/Applications', '--sign', installerIdentity, outPkg], { stdio: 'inherit' });
console.log(`DESKTOP_MACOS_MAS_PKG_SIGNED ${outPkg}`);
