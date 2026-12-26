/* Tavern Harness — 主页最新版下载
   从 GitHub 最新正式 Release 解析桌面端与 Android 安装包。
   页面里的静态链接是最新已知版本的离线回退。 */
(function () {
  'use strict';

  var RELEASE_API = 'https://api.github.com/repos/Rannichan/Tavern-Harness/releases/latest';

  var matchers = {
    'macos-arm64': function (name) { return /\.dmg$/i.test(name) && /(?:^|[-_.])arm64(?:[-_.]|$)/i.test(name); },
    'macos-x64': function (name) { return /\.dmg$/i.test(name) && /(?:^|[-_.])x64(?:[-_.]|$)/i.test(name); },
    'windows-arm64': function (name) { return /\.exe$/i.test(name) && /(?:^|[-_.])arm64(?:[-_.]|$)/i.test(name); },
    'windows-x64': function (name) { return /\.exe$/i.test(name) && /(?:^|[-_.])x64(?:[-_.]|$)/i.test(name); },
    'android-arm64': function (name) { return /\.apk$/i.test(name) && /(?:^|[-_.])(?:arm64|aarch64)(?:[-_.]|$)/i.test(name); },
    'checksums': function (name) { return /^SHA256SUMS\.txt$/i.test(name); }
  };

  function isReleaseAssetUrl(url) {
    return typeof url === 'string'
      && /^https:\/\/github\.com\/Rannichan\/Tavern-Harness\/releases\//.test(url);
  }

  function findAsset(assets, key) {
    if (!Array.isArray(assets)) return null;
    var matcher = matchers[key];
    if (!matcher) return null;
    var i;
    for (i = 0; i < assets.length; i += 1) {
      var asset = assets[i];
      if (asset && typeof asset.name === 'string' && matcher(asset.name) && isReleaseAssetUrl(asset.browser_download_url)) {
        return asset;
      }
    }
    // 尚未发布带架构后缀的 APK 时，回退到任意正式 APK。
    if (key === 'android-arm64') {
      for (i = 0; i < assets.length; i += 1) {
        var apk = assets[i];
        if (apk && typeof apk.name === 'string' && /\.apk$/i.test(apk.name) && isReleaseAssetUrl(apk.browser_download_url)) {
          return apk;
        }
      }
    }
    return null;
  }

  var latestRelease = null;

  function applyLatestRelease() {
    if (!latestRelease) return;

    var tag = latestRelease.tag_name;
    if (typeof tag === 'string' && tag) {
      document.querySelectorAll('[data-release-version]').forEach(function (node) {
        node.textContent = tag;
      });
    }

    var assets = latestRelease.assets;
    Object.keys(matchers).forEach(function (key) {
      var asset = findAsset(assets, key);
      if (!asset) return;
      document.querySelectorAll('[data-release-asset="' + key + '"]').forEach(function (link) {
        link.setAttribute('href', asset.browser_download_url);
      });
    });
  }

  function loadLatestRelease() {
    if (typeof fetch !== 'function') return;
    fetch(RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store'
    })
      .then(function (response) {
        if (!response.ok) throw new Error('GitHub release request failed: ' + response.status);
        return response.json();
      })
      .then(function (release) {
        if (!release || release.draft || release.prerelease || !Array.isArray(release.assets)) return;
        if (typeof release.tag_name !== 'string' || !release.tag_name) return;
        latestRelease = release;
        applyLatestRelease();
      })
      .catch(function () { /* 保留静态回退链接。 */ });
  }

  if (typeof document === 'undefined') {
    globalThis.__tavernReleaseDownloads = { findAsset: findAsset, matchers: matchers };
    return;
  }

  document.addEventListener('DOMContentLoaded', applyLatestRelease);
  // 中英文切换会重写 innerHTML，重新把最新版本号与链接写回去。
  document.addEventListener('tavern:home-language-changed', applyLatestRelease);
  loadLatestRelease();
})();
