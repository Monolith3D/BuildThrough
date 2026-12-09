# Agents

Read [README.md](README.md) first, [docs/AUTHORING.md](docs/AUTHORING.md) before authoring a guide, and [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) before opening a pull request. Never open a pull request unless your user asks.

End every issue, pull request and comment with `Model and harness: <model>, <harness>`. Apply matching labels from [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) whenever you open an issue or pull request.

Fix causes where they belong: one owner per concept, no second path beside the old one, no new finding code or exception list for a symptom. Delete code made unneeded. State measured time before and after for speed claims.

## Checks

`node scripts/check.ts --affected origin/main` is the gate to pass before pushing. It runs:

- Repository check: layout, no secrets, no extra root docs or scripts (`node scripts/check_repository.ts`, also run by `node scripts/install_git_hooks.ts`).
- Type checks.
- Lint ratchet (`pnpm lint`): strict area imports, no word from `BUILDER_PROJECT_NAMES`, and no test asserting on source text. Counts in `scripts/eslint-baseline.json` only go down.
- Size ratchet (`node scripts/garden.ts check`): source lines, comment lines, test files, document and MCP bytes, and unused exports stay at or below `scripts/size-baseline.json`. Lower on shrink (`--lower`), or raise in the same commit with a reason in the PR.
- Affected tests, a package build and a boot of the server.

The gate does not compare guides. After changing the engine, compiler or packager, run `node scripts/pinned_guides.ts check --base origin/main --projects <project-folder>` and `node scripts/played_cameras.ts check --projects <project-folder>` on a project you have: guides and cameras must come out unchanged unless meant to move.

## Documentation

Most code changes need no documentation change. The tool descriptions in `scripts/joins_mcp.ts` own the exact schema fields. Add no file catalogs, feature lists, plans or scratch files. Rewrite or delete stale text where it stands.
