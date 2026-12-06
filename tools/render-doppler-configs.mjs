import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
let renderedCount = 0;

// 1. Cloudflare Worker wrangler.toml
const dbId = process.env.CLOUDFLARE_D1_DATABASE_ID?.trim();
if (dbId) {
  const examplePath = join(root, 'services/remote-signaling/wrangler.toml.example');
  const outPath = join(root, 'services/remote-signaling/wrangler.toml');
  writeFileSync(outPath, readFileSync(examplePath, 'utf8').replaceAll('<CLOUDFLARE_D1_DATABASE_ID>', dbId));
  console.log('Rendered services/remote-signaling/wrangler.toml');
  renderedCount += 1;
}

// 2. Mobile Expo JS env (Interstitial Ad Unit IDs)
const androidUnitId = process.env.EXPO_PUBLIC_ADMOB_ANDROID_INTERSTITIAL_ID?.trim();
const iosUnitId = process.env.EXPO_PUBLIC_ADMOB_IOS_INTERSTITIAL_ID?.trim();
if (androidUnitId || iosUnitId) {
  const lines = [
    ...(androidUnitId ? [`EXPO_PUBLIC_ADMOB_ANDROID_INTERSTITIAL_ID=${androidUnitId}`] : []),
    ...(iosUnitId ? [`EXPO_PUBLIC_ADMOB_IOS_INTERSTITIAL_ID=${iosUnitId}`] : []),
  ];
  writeFileSync(join(root, 'apps/mobile/.env.local'), `${lines.join('\n')}\n`);
  console.log('Rendered apps/mobile/.env.local');
  renderedCount += 1;
}

// 3. Android AdMob App ID (Gradle manifestPlaceholders)
const androidAppId = process.env.ADMOB_ANDROID_APP_ID?.trim();
if (androidAppId) {
  writeFileSync(join(root, 'apps/mobile/android/admob.properties'), `ADMOB_ANDROID_APP_ID=${androidAppId}\n`);
  console.log('Rendered apps/mobile/android/admob.properties');
  renderedCount += 1;
}

// 4. iOS AdMob App ID + Development Team (Xcode xcconfig)
const iosAppId = process.env.ADMOB_IOS_APP_ID?.trim();
const appleTeamId = process.env.APPLE_TEAM_ID?.trim();
if (iosAppId || appleTeamId) {
  const xcconfigLines = [
    ...(iosAppId ? [`ADMOB_IOS_APP_ID = ${iosAppId}`] : []),
    ...(appleTeamId ? [`DEVELOPMENT_TEAM = ${appleTeamId}`] : []),
  ];
  writeFileSync(join(root, 'apps/mobile/ios/AdMob.local.xcconfig'), `${xcconfigLines.join('\n')}\n`);
  const supportDir = join(root, 'apps/mobile/ios/Pods/Target Support Files/Pods-KlodaSecurePhotosSync');
  if (existsSync(supportDir)) {
    const includeLine = '#include? "../../../AdMob.local.xcconfig"';
    for (const file of readdirSync(supportDir)) {
      if (!file.endsWith('.xcconfig')) continue;
      const full = join(supportDir, file);
      const content = readFileSync(full, 'utf8');
      if (!content.includes(includeLine)) {
        writeFileSync(full, `${content.trimEnd()}\n${includeLine}\n`);
      }
    }
  }
  console.log('Rendered apps/mobile/ios/AdMob.local.xcconfig');
  renderedCount += 1;
}

if (renderedCount === 0) {
  console.error('No Doppler config values found. Run via: doppler run -- node tools/render-doppler-configs.mjs');
  process.exit(1);
}
