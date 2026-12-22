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

test('Android Actions workflow builds on push with the required toolchain and optional signing', () => {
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
    2,
    'changelog tests require tags; both jobs must check out full history',
  );
  assert.match(workflow, /assembleDebug/);
  assert.match(workflow, /assembleRelease/);
  assert.match(workflow, /ANDROID_KEYSTORE_BASE64/);
  assert.match(workflow, /apksigner.*verify|verify --verbose/);
  assert.match(workflow, /actions\/upload-artifact@v6/);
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
