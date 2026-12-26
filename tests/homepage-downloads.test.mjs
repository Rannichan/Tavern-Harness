import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// ============================================================
// 主页下载区
// 主页必须同时提供桌面端与 Android 安装包，并从最新 Release 更新链接。
// ============================================================

const root = fileURLToPath(new URL('..', import.meta.url));
const html = readFileSync(`${root}docs/index.html`, 'utf8');
const i18n = readFileSync(`${root}docs/assets/home-i18n.js`, 'utf8');
const css = readFileSync(`${root}docs/assets/tavern.css`, 'utf8');

const assetKeys = ['macos-arm64', 'macos-x64', 'windows-arm64', 'windows-x64', 'android-arm64', 'checksums'];

test('主页下载区覆盖桌面端各架构与 Android APK', () => {
  for (const key of assetKeys) {
    assert.match(html, new RegExp(`data-release-asset="${key}"`), `主页缺少 ${key} 的下载入口`);
  }
  assert.match(html, /id="download-android-title"/);
  assert.match(html, /data-release-asset="android-arm64"[^>]*href="[^"]*\.apk"/);
  assert.match(html, /data-release-version/);
  assert.match(html, /release-downloads\.js/);
  assert.doesNotMatch(html, /v1\.0\.1/, '主页不应再残留旧版本链接');
});

test('静态回退链接与展示版本保持一致', () => {
  const versions = new Set(
    Array.from(html.matchAll(/releases\/download\/(v[^/]+)\//g), (match) => match[1]),
  );
  assert.equal(versions.size, 1, '静态回退链接应指向同一个版本');
  const version = Array.from(versions)[0];
  assert.equal(html.match(/data-release-version>([^<]+)</)?.[1], version);
});

test('三种平台并排展示，窄屏自动堆叠', () => {
  assert.match(css, /\.desktop-download-platforms\s*\{[^}]*grid-template-columns:\s*repeat\(3,/);
  assert.match(css, /@media \(max-width: 980px\)[\s\S]*?\.desktop-download-platforms\s*\{[^}]*grid-template-columns:\s*1fr/);
  assert.match(css, /\.download-platform-android \.download-options\s*\{\s*grid-template-columns:\s*1fr;/);
});

test('窄屏安装指引卡片不会被代码块撑出视口', () => {
  assert.match(css, /\.step-card\s*\{[^}]*min-width:\s*0/);
  assert.match(css, /@media \(max-width: 980px\)[\s\S]*?\.start-grid, \.magic-grid, \.world-grid\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\)/);
});

test('中英文切换后重新应用最新版本号与链接', () => {
  assert.match(i18n, /tavern:home-language-changed/);
  assert.match(i18n, /Download the latest release/);
  assert.match(i18n, /Android APK/);
  assert.match(i18n, /data-release-asset="checksums"/);
});

test('根据 Release asset 名称匹配各平台安装包', async () => {
  await import('../docs/assets/release-downloads.js');
  const { findAsset } = globalThis.__tavernReleaseDownloads;
  const asset = (name) => ({ name, browser_download_url: `https://github.com/Rannichan/Tavern-Harness/releases/download/v9.9.9/${name}` });

  const assets = [
    asset('SHA256SUMS.txt'),
    asset('Tavern.Harness-9.9.9-arm64.dmg'),
    asset('Tavern.Harness-9.9.9-x64.dmg'),
    asset('Tavern.Harness.Setup.9.9.9-arm64.exe'),
    asset('Tavern.Harness.Setup.9.9.9-x64.exe'),
    asset('Tavern-Harness-9.9.9-android-arm64.apk'),
  ];

  assert.equal(findAsset(assets, 'macos-arm64')?.name, 'Tavern.Harness-9.9.9-arm64.dmg');
  assert.equal(findAsset(assets, 'macos-x64')?.name, 'Tavern.Harness-9.9.9-x64.dmg');
  assert.equal(findAsset(assets, 'windows-arm64')?.name, 'Tavern.Harness.Setup.9.9.9-arm64.exe');
  assert.equal(findAsset(assets, 'windows-x64')?.name, 'Tavern.Harness.Setup.9.9.9-x64.exe');
  assert.equal(findAsset(assets, 'android-arm64')?.name, 'Tavern-Harness-9.9.9-android-arm64.apk');
  assert.equal(findAsset(assets, 'checksums')?.name, 'SHA256SUMS.txt');
});

test('APK 没有架构后缀时回退到任意 APK，并拒绝仓库外的链接', async () => {
  await import('../docs/assets/release-downloads.js');
  const { findAsset } = globalThis.__tavernReleaseDownloads;
  const apk = { name: 'Tavern-Harness-9.9.9.apk', browser_download_url: 'https://github.com/Rannichan/Tavern-Harness/releases/download/v9.9.9/Tavern-Harness-9.9.9.apk' };
  assert.equal(findAsset([apk], 'android-arm64')?.name, apk.name);

  const external = { name: 'Tavern.Harness-9.9.9-arm64.dmg', browser_download_url: 'https://example.com/Tavern.Harness-9.9.9-arm64.dmg' };
  assert.equal(findAsset([external], 'macos-arm64'), null);
});
