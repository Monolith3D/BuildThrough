# Agents

Read [README.md](README.md), [docs/AUTHORING.md](docs/AUTHORING.md) before authoring a guide, and [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) before opening a PR. Never open a PR unless asked.

Write every issue and PR for a human reader first: plain title and 1 to 2 plain-English sentences stating what it solves and how, with no internal jargon. End every issue, PR and comment with one line naming the model that wrote it (for example, `Written by <Model> on behalf of <handle>` or `Model: <model>`), without naming harnesses or internal provider pools. Apply matching issue labels from [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md).

Fix causes at their owner: one owner per concept, no second path beside the old one, no new finding code or exception list for a symptom. Delete unneeded code. State measured before/after times for speed claims.

## Checks

Pass `node scripts/check.ts --affected origin/main` before pushing:

- Repository check (`node scripts/check_repository.ts`, also run by `node scripts/install_git_hooks.ts`): layout, no secrets, no extra root docs or scripts.
- Type checks.
- Lint ratchet (`pnpm lint`): area imports, no `BUILDER_PROJECT_NAMES` words, no source-text assertions. `scripts/eslint-baseline.json` only drops.
- Size ratchet (`node scripts/garden.ts check`): source lines, comments, tests, doc/MCP bytes and unused exports stay at or below `scripts/size-baseline.json` (`--lower` on shrink, or justify raises in the PR).
- Affected tests, package build and server boot.

After engine, compiler or packager changes, also run `node scripts/pinned_guides.ts check --base origin/main --projects <dir>` and `node scripts/played_cameras.ts check --projects <dir>`: guides and cameras must stay unchanged unless meant to move.

## Documentation

Most code changes need no doc update. `scripts/joins_mcp.ts` owns schema fields. Add no file catalogs, feature lists, plans or scratch files. Rewrite or delete stale text in place.
