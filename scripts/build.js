'use strict';
// Packages dist/Anom-darwin-<arch>/Anom.app, signed for use on this Mac.
const path = require('node:path');
const { execFileSync } = require('node:child_process');

async function main() {
  const { packager } = await import('@electron/packager');
  const { flipFuses, FuseVersion, FuseV1Options } = await import('@electron/fuses');
  const root = path.join(__dirname, '..');
  const [out] = await packager({
    dir: root,
    out: path.join(root, 'dist'),
    overwrite: true,
    asar: true,
    name: 'Anom',
    appBundleId: 'com.anom.browser',
    appCategoryType: 'public.app-category.productivity',
    icon: path.join(root, 'assets', 'icon.icns'),
    ignore: [/^\/(test|scripts|dist|assets)($|\/)/, /^\/\.gitignore$/, /^\/README\.md$/],
    extendInfo: {
      NSQuitAlwaysKeepsWindows: false,
      NSCameraUsageDescription: 'Sites you allow in Anom can use the camera. Its real name is hidden while the disguise is on.',
      NSMicrophoneUsageDescription: 'Sites you allow in Anom can use the microphone. Its real name is hidden while the disguise is on.',
    },
  });
  const bundle = path.join(out, 'Anom.app');
  await flipFuses(bundle, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  });
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle]);
  execFileSync('codesign', ['--verify', '--deep', '--strict', bundle]);
  console.log(bundle);
}
main().catch((err) => { console.error(err); process.exit(1); });
