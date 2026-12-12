---
name: esj-downloader-dev
description: Develop, debug, review, test, document, or release ESJ Novel Downloader. Use for this repository's chapter downloads, cache ownership, TXT/HTML/EPUB exports, mapping fonts, glyph libraries, and localization.
---

# ESJ Project Workflow

Check the requested scope, branch, and worktree. Preserve unrelated edits. Keep reviews, proposals, and release assessments read-only unless changes are also requested. Builds may regenerate ignored artifacts in `dist/`. Compare exact fetched commits when asked for current upstream source.

Follow [Contributing](../../../CONTRIBUTING.md) for branches, commits, PRs, and publication. Commits, pushes, version changes, tags, releases, and committing `dist/` each need authorization. Continue operations already authorized.

## Project tasks

Read [代码与注释](../../../CONTRIBUTING.md#代码与注释) before editing or reviewing source, tests, UI text, or templates. Use [Architecture](../../../docs/architecture.md) to locate the owning module, then trace callers and exit paths. For persisted data changes, explain how existing records are read, migrated, or invalidated.

- **Development and debugging.** Reuse existing code where it fits. Tie new abstractions, compatibility paths, and safeguards to a concrete need. Preserve cache write ownership, the distinction between saving and discarding on cancellation, and export isolation across tasks.
- **Review.** For each defect, identify the trigger, impact, and supporting code or test. Separate optional simplifications from defects.
- **Verification.** Select focused tests, stress tests, and browser or export checks from [Testing](../../../docs/testing.md). Run `npm run build` for script changes. Distinguish saved-page replay from live-site tests and file structure checks from reader rendering.
- **Documentation.** Verify claims against the implementation. Check both READMEs for user-visible changes. For skill edits, follow [维护项目 Skill](../../../CONTRIBUTING.md#维护项目-skill), including the separate formatting check.
- **Glyph library.** When changing the index, decoder, bundled dependencies, licenses, or script version, follow [构建发行字库](../../../resources/README.md#构建发行字库). Running `npm run build:glyph` rewrites `src/storage/glyph-release.ts`. Append `-- --check` to verify an existing candidate without changing that file.

## Release tasks

1. Establish the exact candidate, clean worktree, package/lockfile version, and relevant remote state. Read `.github/workflows/release.yml`, `script-meta.js`, and `rollup.config.js` to verify tag policy and artifact provenance. A future tag need not exist during assessment.
2. Rebuild the glyph ZIP against the candidate's pinned metadata with `npm run build:glyph -- --check`. Then run `npm run build` and `npm run test:stress`, plus applicable real-page, migration, and exported-file checks from the testing guide. Chrome + Tampermonkey is the active release combination. Record only verified combinations.
3. Report readiness, supporting evidence, and any outstanding checks. Missing required acceptance checks block publication.
4. For authorized publication, inspect existing runs/releases before retrying. Pushing a `v*` tag triggers release creation. After publication, verify tag SHA/ancestry, workflow outcome, prerelease status, userscript header/content, and the same-tag glyph ZIP's size and SHA-256 against the candidate. Report installation or upgrade checks separately.

## Delivery

For changes, review the scoped diff and run `git diff --check`. Report the result, checks actually run, unverified scope, and commit or publication state. Keep run-specific evidence in the task or PR.
