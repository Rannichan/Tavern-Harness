import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { toProxyUrl } from '../src/core/proxy.ts';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('Android build dependencies stay out of desktop production dependencies', () => {
  const packageJson = JSON.parse(read('package.json'));
  for (const name of ['@capacitor/android', '@capawesome/capacitor-nodejs', '@capacitor/cli']) {
    assert.ok(packageJson.devDependencies[name], `${name} must be a build-only dependency`);
    assert.equal(packageJson.dependencies[name], undefined, `${name} must not be installed at runtime`);
  }
  assert.equal(packageJson.dependencies['@capacitor/core'], '^9.2.0');
  assert.equal(packageJson.dependencies['@capacitor/app'], '^9.0.3');
  assert.ok(
    packageJson.build.files.includes('!node_modules/**/android/build/**'),
    'desktop packaging must exclude Android Gradle intermediates from node_modules',
  );
});

test('Android derives its version from package.json and supports CI signing env variables', () => {
  const gradle = read('android/app/build.gradle');
  assert.match(gradle, /rootProject\.file\('\.\.\/package\.json'\)/);
  assert.match(gradle, /versionCode appVersionCode/);
  assert.match(gradle, /versionName appVersionName/);
  assert.match(gradle, /ANDROID_KEYSTORE_PATH/);
  assert.match(gradle, /signingConfig signingConfigs\.release/);
});

test('Android permits cleartext only for the app-internal loopback service', () => {
  const capacitorConfig = read('capacitor.config.ts');
  assert.match(capacitorConfig, /cleartext:\s*false/);
  assert.doesNotMatch(capacitorConfig, /cleartext:\s*true/);

  const securityConfig = read('android/app/src/main/res/xml/network_security_config.xml');
  assert.match(securityConfig, /<base-config\s+cleartextTrafficPermitted="false"\s*\/>/);
  assert.match(securityConfig, /<domain-config\s+cleartextTrafficPermitted="true">/);
  assert.match(securityConfig, />127\.0\.0\.1<\/domain>/);
  assert.match(securityConfig, />localhost<\/domain>/);
  assert.doesNotMatch(securityConfig, /capacitor:cleartext/, 'cap sync must not rewrite the restricted policy');
});

test('Android Build workflow builds debug APKs and delegates signed release builds', () => {
  const workflow = read('.github/workflows/android-build.yml');
  assert.match(workflow, /name: Android Build/);
  assert.match(workflow, /push:\s*\n\s+branches:/);
  assert.match(workflow, /node-version:\s*24/);
  assert.match(workflow, /java-version:\s*21/);
  assert.match(workflow, /platforms\/android-37\.0/);
  assert.match(workflow, /Verify preinstalled Android SDK/);
  assert.doesNotMatch(workflow, /android-actions\/setup-android/);
  assert.equal(
    (workflow.match(/fetch-depth:\s*0/g) ?? []).length,
    1,
    'changelog tests require tags; build-debug must check out full history',
  );
  assert.match(workflow, /assembleDebug/);
  assert.match(workflow, /actions\/upload-artifact@v6/);
  assert.match(workflow, /group: android-\$\{\{ github\.event_name \}\}-\$\{\{ github\.ref \}\}/);
  assert.match(workflow, /uses: \.\/\.github\/workflows\/android-release\.yml/);
  assert.match(workflow, /secrets: inherit/);
  assert.doesNotMatch(workflow, /tags:\s*\n\s+- 'v\*\.\*\.\*'/, 'release tags must use the unified release workflow');
  assert.doesNotMatch(workflow, /contents: write/);

  const release = read('.github/workflows/android-release.yml');
  assert.match(release, /workflow_call:/);
  assert.match(release, /node-version:\s*24/);
  assert.match(release, /java-version:\s*21/);
  assert.match(release, /assembleRelease/);
  assert.match(release, /ANDROID_KEYSTORE_BASE64:/);
  assert.match(release, /apksigner.*verify|verify --verbose/);
  assert.match(release, /name: android-release-apk/);
  assert.match(release, /Tavern-Harness-\$\{version\}-android-arm64\.apk/);
  assert.match(release, /actions\/upload-artifact@v6/);
  assert.doesNotMatch(release, /contents: write/);
});

test('Desktop Release publishes the signed Android APK inside the draft release assets', () => {
  const workflow = read('.github/workflows/desktop-release.yml');
  assert.match(workflow, /^  build-android:/m);
  assert.match(workflow, /uses: \.\/\.github\/workflows\/android-release\.yml/);
  assert.match(workflow, /secrets: inherit/);
  assert.match(workflow, /needs: \[validate, build-macos, build-windows, build-android\]/);
  assert.match(workflow, /name: android-release-apk/);
  assert.match(workflow, /ref: refs\/tags\/\$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.tag \|\| github\.ref_name \}\}/);

  const downloadIndex = workflow.indexOf('Download Android release APK');
  const checksumIndex = workflow.indexOf('Generate checksums');
  assert.ok(downloadIndex >= 0, 'release workflow must download the Android APK');
  assert.ok(downloadIndex < checksumIndex, 'APK must be present before SHA256SUMS.txt is generated');
  assert.match(workflow, /Tavern-Harness-\$\{RELEASE_TAG#v\}-android-arm64\.apk/);
  assert.ok(
    (workflow.match(/gh release (?:create|upload)/g) ?? []).length >= 2,
    'existing draft create/update paths must both include release-assets',
  );
});

test('HTTP providers with LAN hostnames use the same-origin proxy fallback', () => {
  const previousWindow = globalThis.window;
  globalThis.window = { location: { origin: 'http://127.0.0.1:8765' } };
  try {
    assert.equal(
      toProxyUrl('http://ollama.local:11434/v1'),
      'http://127.0.0.1:8765/api/ollama.local:11434/v1',
    );
    assert.equal(
      toProxyUrl('https://api.deepseek.com/v1'),
      'http://127.0.0.1:8765/api/https/api.deepseek.com/v1',
    );
    assert.equal(toProxyUrl('ftp://192.168.1.5/models'), null);
    assert.equal(toProxyUrl('http://127.0.0.1:11434/v1'), 'http://127.0.0.1:8765/api/127.0.0.1:11434/v1');
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});
