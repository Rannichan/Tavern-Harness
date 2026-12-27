# Contributing to Tavern Harness

Thank you for contributing to Tavern Harness. Contributions of bug fixes, features, documentation improvements, tests, and design feedback are welcome.

## Before You Start

- Search existing [issues](https://github.com/Rannichan/Tavern-Harness/issues) before opening a new one.
- For substantial features or behavior changes, open an issue first to discuss the proposal.
- Never include API keys, exported private data, or other sensitive information in issues, commits, or pull requests.

## Development Setup

**Requirements:** Node.js 22.6 or later and npm.

```bash
git clone https://github.com/Rannichan/Tavern-Harness.git
cd Tavern-Harness
npm install
npm run dev
```

The development server defaults to port 5173 and selects another available port when necessary.

`npm run dev` runs Vite with a thin adapter (`server/local-service/vite-plugin.mjs`). `npm run build && npm run preview` starts the standalone Node server (`server/local-server.mjs`), which serves `dist/` and the same `/api*` endpoints; the `npx` CLI and the Electron app use that same standalone entry. Backend middlewares, proxy rules and child-process supervision live in `server/local-service/` and are shared by both paths.

## Branch and Pull Request Workflow

`main` is the stable branch. Do not push directly to it.

1. Create a branch from the latest `main` using a descriptive name, such as `fix/provider-timeout` or `feat/game-export`.
2. Keep each pull request focused on one change.
3. Run the relevant checks locally.
4. Open a pull request against `main` and describe the change clearly.
5. Address review feedback and keep the branch up to date when requested.

Pull requests should include:

- A concise summary of the problem and solution.
- Steps used to test the change.
- Screenshots or recordings for visible UI changes.
- Linked issues where applicable, for example `Closes #123`.

Maintainers may request changes before merging. Please do not merge your own pull request unless you have been explicitly granted permission.

## Checks

Run the relevant commands before submitting a pull request:

```bash
npm run build
npm run test:command-service
npm run test:yolo-mode
```

`npm run build` type-checks the project and creates a production build. Tests live in `tests/` and run on Node's built-in test runner; `npm test` runs the whole suite. Add or update tests when changing behavior covered by the existing test suites.

## Code Guidelines

- Follow the principle of minimal change: make the smallest complete change that solves the stated problem, preserves existing behavior, and avoids unnecessary dependencies, abstractions, configuration, or scope expansion.
- Keep changes small, readable, and consistent with surrounding code.
- Avoid unrelated refactors in the same pull request.
- Use clear names and comments only where the intent is not obvious.
- Preserve the existing UI's visual language. New or changed screens must match the established layout, spacing, typography, colors, controls, responsive behavior, and interaction patterns; do not introduce a distinct visual style without prior discussion.
- Treat the existing UI and its shared styles as the source of truth. Reuse existing components, styles, design tokens, and assets where possible instead of creating parallel UI patterns.
- For visible UI changes, screenshots or recordings and checks at relevant desktop and mobile viewport sizes are recommended.
- Preserve local-first behavior: user data and API keys must remain in browser storage and must not be logged or uploaded unintentionally.
- Sanitize or validate untrusted input appropriately, especially when it reaches rendered HTML, network requests, or tool execution.

## Documentation

- Keep [README.md](README.md) and [README.zh.md](README.zh.md) concise and focused on users: installation, startup, configuration, core features, and common commands.
- Keep the English and Chinese READMEs consistent when changing shared user-facing content.
- Put detailed implementation, architecture, and API documentation in [docs/](docs/), then link to it from the READMEs when appropriate.

## Reporting Bugs

Open an issue with:

- A clear description of the expected and actual behavior.
- Reproduction steps.
- Browser and operating-system version.
- Relevant console errors or exported non-sensitive data.

Remove API keys, tokens, personal information, and private conversation content before sharing logs or exports.

## Releases and Changelog

Every npm version has exactly one file in [`changelog/`](changelog/), named `v<major>.<minor>.<patch>.md`. The file is the single source of truth; `src/generated/changelog.json` and `CHANGELOG.md` are generated from it and must not be edited by hand.

Adding an entry while developing:

```bash
npm run changelog:new -- --version 0.1.13 --write   # drafts from commits since the last tag
# edit changelog/v0.1.13.md: user-facing Chinese + English bullets
npm run changelog:build                             # regenerates JSON and CHANGELOG.md
npm run changelog:check                             # verifies tag/file/version consistency
```

Release order matters: `npm run changelog:check` requires the newest changelog version to equal `package.json.version`. While that version is still unreleased (no tag yet), check and `npm test` only **warn** that the tag is missing; every older version must still have a matching tag, and a tag must never point at a missing file. Publishing is stricter: `prepublishOnly` runs `changelog:check:release`, which turns the missing tag on the current version into an error. A release therefore goes:

```bash
git status                                          # clean tree
npm test                                            # green before bumping
npm version 0.1.13 --no-git-tag-version             # bump package.json + lockfile only
npm run changelog:new -- --version 0.1.13 --write   # draft from the last tag
$EDITOR changelog/v0.1.13.md                        # rewrite into user-facing Chinese + English
npm run changelog:build                             # regenerate JSON / CHANGELOG.md
npm test && npm run build                           # tag still missing: warning, not an error
git add -A && git commit -m "chore(release): v0.1.13"
git tag -a v0.1.13 -m 0.1.13
npm run changelog:check:release                     # now the tag is required and must match
git push --follow-tags && npm publish               # prepublishOnly re-runs build + release check
```

Pushing a `vX.Y.Z` tag starts the **Desktop Release** GitHub Actions workflow. It validates that the tag matches `package.json`, runs the full test/build/release checks, and builds the desktop installers plus the signed Android APK:

- macOS Apple Silicon (`arm64`) DMG
- macOS Intel (`x64`) DMG
- Windows `x64` NSIS installer
- Windows `arm64` NSIS installer
- Android `arm64-v8a` signed APK (requires the Android signing repository secrets)

After every build succeeds, the workflow creates a **draft** GitHub Release for the existing tag, uploads the installers, blockmaps/update metadata, the Android APK, and `SHA256SUMS.txt`, and uses `changelog/vX.Y.Z.md` as its release notes. Review the draft and its assets before publishing it. The workflow can also be started manually with an existing tag from **Actions → Desktop Release → Run workflow**.

In-app updates download the current platform's DMG/EXE or Android APK from that Release and use `SHA256SUMS.txt` for desktop integrity checks. Keep those assets and the installer naming convention in `server/local-service/update-info.mjs` in sync when changing `electron-builder`'s `artifactName` settings. GitHub replaces spaces in uploaded asset names with dots; the updater accounts for that when building download URLs.

The current workflow intentionally disables code-signing certificate discovery. macOS Gatekeeper and Windows SmartScreen may therefore warn users about an unidentified publisher. Do not publish the draft as a signed build unless signing and macOS notarization have been configured and verified separately.

If a release has to be aborted before the commit, restore `package.json` and delete the draft file; nothing is published until the final step.

Guidelines for entries:

- Write for players, not committers: describe what changed and why it matters.
- Keep `新增 / 改进 / 修复` short; put refactors, docs, and tooling under `内部`.
- Set `breaking: true` when users must act (data migration, config changes, CLI flags); the app highlights these.
- Traditional Chinese falls back to Simplified Chinese in the app; only Chinese and English need to be written.

## Versioning

Tavern Harness is an application, not a library, so `1.0.0` and later promise stability for what users actually depend on rather than for a JavaScript API:

| Change | Release |
| --- | --- |
| Local data that the new version cannot read without a manual migration | Major |
| Workspace file format, skill manifest format, or `bin/cli.js` flags removed or given new meaning | Major |
| Configuration file or environment variable renamed | Major |
| New feature that works on existing data (auto-migration included) | Minor |
| Bug fix, wording, styling, or internal refactor | Patch |

A `breaking: true` entry is what justifies the next major version; keep the two in step. Avoid a major bump for adding a feature: write the migration instead, so old local data keeps loading.

## License

Tavern Harness is licensed under AGPL-3.0-only. By submitting a contribution, you agree to license it under AGPL-3.0-only and confirm that you have the right to do so. You retain copyright in your contribution.

Contributions included in historical MIT-licensed releases remain available under the terms applicable to those releases.
