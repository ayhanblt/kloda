import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { root } from './native-build-common.mjs';

const platform = process.argv[2];
if (!['android', 'ios'].includes(platform) || process.argv.length !== 3) {
  throw new Error('Expected android or ios');
}
console.log(`Delegated to unified libkloda_core build for ${platform} (with S3 enabled).`);
const script = join(root, platform === 'android' ? 'tools/build-native-android.mjs' : 'tools/build-native-ios.mjs');
const result = spawnSync(process.execPath, [script], {
  cwd: root,
  env: { ...process.env, KLODA_S3_NATIVE: '1' },
  stdio: 'inherit',
});
if (result.error || result.status !== 0) process.exit(result.status || 1);
