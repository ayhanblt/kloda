import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
  console.error('build-macos-dmg.mjs only runs on macOS.');
  process.exit(1);
}

const root = fileURLToPath(new URL('../', import.meta.url));
const desktop = join(root, 'apps/desktop');
const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'));
const releaseDir = join(desktop, 'dist/release/macos');
const appPath = join(releaseDir, 'Kloda.app');
if (!existsSync(appPath)) {
  throw new Error(`Missing signed app bundle: ${appPath}. Run build-desktop-release.mjs first.`);
}

const archLabel = process.arch === 'arm64' ? 'arm64' : 'x64';
const finalDmg = join(releaseDir, `Kloda-${pkg.version}-macos-${archLabel}.dmg`);
const rwDmg = join(releaseDir, 'Kloda-staging-rw.dmg');
const staging = join(releaseDir, 'dmg-staging');
const volumeName = `Kloda ${pkg.version}`;
const docsUrl = 'https://github.com/ayhanblt/kloda/blob/main/docs/DOCUMENTATION.md';

rmSync(staging, { recursive: true, force: true });
rmSync(rwDmg, { force: true });
rmSync(finalDmg, { force: true });
mkdirSync(join(staging, '.background'), { recursive: true });

// Stage Kloda.app (preserving symlinks/signatures via ditto)
execFileSync('/usr/bin/ditto', [appPath, join(staging, 'Kloda.app')], { stdio: 'inherit' });
symlinkSync('/Applications', join(staging, 'Applications'));

// Stage background artwork, volume icon, and documentation/legal extras
const bgSrc = join(desktop, 'build/dmg-background.png');
if (existsSync(bgSrc)) {
  copyFileSync(bgSrc, join(staging, '.background/dmg-background.png'));
}
const volIconSrc = join(desktop, 'build/icon.icns');
if (existsSync(volIconSrc)) {
  copyFileSync(volIconSrc, join(staging, '.VolumeIcon.icns'));
}
writeFileSync(
  join(staging, 'Documentation.webloc'),
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>URL</key><string>${docsUrl}</string></dict></plist>\n`,
);
if (existsSync(join(root, 'LICENSE'))) copyFileSync(join(root, 'LICENSE'), join(staging, 'LICENSE.txt'));
if (existsSync(join(root, 'NOTICE'))) copyFileSync(join(root, 'NOTICE'), join(staging, 'NOTICE.txt'));

// Hide dot-assets on macOS so Finder hides them by default
for (const hiddenItem of ['.background', '.VolumeIcon.icns']) {
  const hiddenPath = join(staging, hiddenItem);
  if (existsSync(hiddenPath)) {
    try {
      execFileSync('/usr/bin/chflags', ['hidden', hiddenPath], { stdio: 'pipe' });
    } catch {
      // Optional hidden flag.
    }
  }
}

// Create writable DMG
execFileSync('/usr/bin/hdiutil', [
  'create',
  '-volname', volumeName,
  '-srcfolder', staging,
  '-ov',
  '-format', 'UDRW',
  rwDmg,
], { stdio: 'inherit' });

// Detach any stale mounted volume with the same name before attaching
try {
  execFileSync('/usr/bin/hdiutil', ['detach', `/Volumes/${volumeName}`, '-quiet'], { stdio: 'pipe' });
} catch {
  // Not mounted.
}

// Attach, apply Finder layout + custom volume icon, then detach
const attachOut = execFileSync('/usr/bin/hdiutil', [
  'attach', '-readwrite', '-noverify', '-noautoopen', rwDmg,
], { encoding: 'utf8' });
const mountLine = attachOut.split('\n').find((line) => line.includes('/Volumes/'));
const mountPoint = mountLine ? mountLine.slice(mountLine.indexOf('/Volumes/')).trim() : `/Volumes/${volumeName}`;

try {
  if (existsSync('/usr/bin/SetFile') && existsSync(join(mountPoint, '.VolumeIcon.icns'))) {
    try {
      execFileSync('/usr/bin/SetFile', ['-a', 'C', mountPoint], { stdio: 'pipe' });
    } catch {
      // Optional metadata attribute.
    }
  }
  const appleScript = `
    tell application "Finder"
      tell disk "${volumeName}"
        open
        set current view of container window to icon view
        set toolbar visible of container window to false
        set statusbar visible of container window to false
        set the bounds of container window to {180, 120, 840, 656}
        set viewOptions to the icon view options of container window
        set arrangement of viewOptions to not arranged
        set icon size of viewOptions to 84
        set text size of viewOptions to 12
        try
          set background picture of viewOptions to file ".background:dmg-background.png"
        end try
        set position of item "Kloda.app" of container window to {185, 178}
        set position of item "Applications" of container window to {475, 178}
        try
          set position of item "Documentation.webloc" of container window to {185, 338}
          set position of item "LICENSE.txt" of container window to {330, 338}
          set position of item "NOTICE.txt" of container window to {475, 338}
        end try
        -- Move hidden system entries off-screen for users with Show Hidden Files enabled
        try
          set position of item ".background" of container window to {1200, 1200}
        end try
        try
          set position of item ".fseventsd" of container window to {1200, 1200}
        end try
        try
          set position of item ".VolumeIcon.icns" of container window to {1200, 1200}
        end try
        try
          set position of item ".DS_Store" of container window to {1200, 1200}
        end try
        try
          set position of item ".Trashes" of container window to {1200, 1200}
        end try
        close
        open
        update without registering applications
        delay 1
      end tell
    end tell
  `;
  try {
    execFileSync('/usr/bin/osascript', ['-e', appleScript], { stdio: 'pipe', timeout: 25000 });
  } catch {
    console.warn('Finder DMG layout skipped (headless/non-GUI session); functional DMG contents remain intact.');
  }
} finally {
  execFileSync('/usr/bin/hdiutil', ['detach', mountPoint, '-quiet'], { stdio: 'inherit' });
}

// Convert to compressed read-only UDZO DMG
execFileSync('/usr/bin/hdiutil', [
  'convert', rwDmg,
  '-format', 'UDZO',
  '-imagekey', 'zlib-level=9',
  '-ov',
  '-o', finalDmg,
], { stdio: 'inherit' });

rmSync(rwDmg, { force: true });
rmSync(staging, { recursive: true, force: true });

const signIdentity = process.env.KLODA_MAC_SIGN_IDENTITY?.trim();
if (signIdentity) {
  execFileSync('/usr/bin/codesign', [
    '--force', '--sign', signIdentity, '--timestamp', finalDmg,
  ], { stdio: 'inherit' });
}

console.log(`DESKTOP_MACOS_DMG_READY ${finalDmg}`);
