import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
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

test('Android cold start waits behind the native splash for the embedded service', () => {
  const activity = read('android/app/src/main/java/com/rannichan/tavernharness/MainActivity.java');
  assert.match(activity, /SplashScreen\.installSplashScreen\(this\)/);
  assert.match(activity, /setKeepOnScreenCondition/);
  assert.match(activity, /isLocalServiceReady\(\)/);
  assert.match(activity, /webView\.stopLoading\(\)/);
  assert.match(activity, /loadUrl\(APP_URL\)/);
  assert.doesNotMatch(activity, /getErrorUrl\(\)/, 'startup must not navigate to the error page');

  const styles = read('android/app/src/main/res/values/styles.xml');
  assert.match(styles, /windowSplashScreenBackground/);
  assert.match(styles, /windowSplashScreenAnimatedIcon/);
  assert.match(styles, /postSplashScreenTheme/);
  assert.doesNotMatch(styles, /@drawable\/splash\b/, 'the launch theme must not use the static full-screen image');

  const light = read('android/app/src/main/res/values/colors.xml');
  const dark = read('android/app/src/main/res/values-night/colors.xml');
  const background = (xml) => xml.match(/name="splash_background">([^<]+)</)?.[1];
  assert.equal(background(light), '#FFFFFF');
  assert.equal(background(dark), '#101418');
  assert.notEqual(background(light), background(dark), 'the splash background must follow the system night mode');
});

test('Android splash uses a dedicated high-resolution logo for every density', () => {
  const styles = read('android/app/src/main/res/values/styles.xml');
  assert.match(styles, /windowSplashScreenAnimatedIcon">@drawable\/splash_logo</);
  for (const [density, size] of [
    ['mdpi', 288],
    ['hdpi', 432],
    ['xhdpi', 576],
    ['xxhdpi', 864],
    ['xxxhdpi', 1152],
  ]) {
    const path = `android/app/src/main/res/drawable-${density}/splash_logo.png`;
    assert.ok(existsSync(new URL(`../${path}`, import.meta.url)), `${path} must exist`);
    const png = readFileSync(new URL(`../${path}`, import.meta.url));
    assert.equal(png.readUInt32BE(16), size, `${path} width`);
    assert.equal(png.readUInt32BE(20), size, `${path} height`);
  }
  assert.ok(
    readFileSync(new URL('../android/app/src/main/res/drawable-xxxhdpi/splash_logo.png', import.meta.url)).length > 150_000,
    'the xxxhdpi splash logo must keep enough detail for a 288dp icon',
  );
});

test('Android opts into edge-to-edge system bars while keeping safe-area padding', () => {
  const html = read('index.html');
  assert.match(html, /name="viewport"[^>]*viewport-fit=cover/);

  const capacitorConfig = read('capacitor.config.ts');
  assert.match(
    capacitorConfig,
    /SystemBars:\s*\{[\s\S]*?insetsHandling:\s*'disable'/,
    'safe-area insets are handled by MainActivity so WebView < 140 stays edge-to-edge',
  );

  const theme = read('src/theme/theme.ts');
  assert.match(theme, /SystemBars[\s\S]*?setStyle\(\{\s*style:\s*dark\s*\?\s*SystemBarsStyle\.Dark/);

  const activity = read('android/app/src/main/java/com/rannichan/tavernharness/MainActivity.java');
  assert.match(activity, /setOnApplyWindowInsetsListener/);
  assert.match(activity, /--safe-area-inset-top/);
  assert.match(activity, /onPageCommitVisible/);
  assert.match(activity, /mandatorySystemGestures/, 'gesture handles hidden from navigationBars must stay clear');

  const globalCss = read('src/theme/global.css');
  assert.match(globalCss, /var\(--safe-area-inset-bottom,\s*env\(safe-area-inset-bottom\)\)/);
  assert.match(globalCss, /var\(--safe-area-inset-top,\s*env\(safe-area-inset-top\)\)/);
  assert.match(
    globalCss,
    /\.app-shell::before\s*\{[^}]*height:\s*var\(--safe-top\);[^}]*background:\s*var\(--surface\);/,
    'the collapsed mobile topbar must not expose the page background in the status bar area',
  );
});

test('Android startup overlay fades frame-by-frame after the main UI has painted', () => {
  const globalCss = read('src/theme/global.css');
  assert.match(
    globalCss,
    /\.startup-loading\s*\{[^}]*z-index:\s*40000;[^}]*pointer-events:\s*none;/,
    'the overlay must cover the app before and while it fades out',
  );

  const app = read('src/App.tsx');
  assert.match(
    app,
    /requestAnimationFrame\(\(\) => \{[\s\S]*?requestAnimationFrame\(waitForFonts\)/,
    'the fade must start only after the main UI has been painted',
  );
  assert.match(
    app,
    /const progress = Math\.min\(1, \(now - startedAt\) \/ duration, frames \/ minFrames\)/,
    'a frame-driven clock must keep the fade visible even when frames are dropped',
  );
  assert.match(
    app,
    /STARTUP_REVEAL_MIN_FRAMES = 30/,
    'the crossfade needs a minimum rendered-frame count',
  );
  assert.match(
    app,
    /matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches/,
    'reduced motion should use the shorter fade rather than removing it',
  );
  assert.match(app, /STARTUP_REVEAL_REDUCED_MS = 200/);
  assert.match(app, /fonts\.ready\.then\(begin\)/, 'wait for pending web fonts before fading');
  assert.match(app, /ref=\{startupOverlayRef\}/);
});

test('Android no longer depends on the legacy bootstrap error page', () => {
  assert.doesNotMatch(read('capacitor.config.ts'), /errorPath/);
  assert.equal(
    existsSync(new URL('../public/android-bootstrap.html', import.meta.url)),
    false,
    'the native splash and MainActivity health check own startup now',
  );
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
