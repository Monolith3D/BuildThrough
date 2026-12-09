# Agents

Read [README.md](README.md) first, [docs/AUTHORING.md](docs/AUTHORING.md) before authoring a guide, and [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) before opening a pull request. Never open a pull request unless your user asks.

Fix a cause in the code that owns it: one owner per concept, no second path beside the old one, and no new finding code or exception list for a symptom. Delete code a change makes unneeded. A speed claim states the measured time before and after.

## Checks

`node scripts/check.ts --affected origin/main` is the gate to pass before pushing. It runs:

- The repository check: layout, no secrets, and a root with no extra documents or scripts (`node scripts/check_repository.ts`). The pre-commit hook runs it too (`node scripts/install_git_hooks.ts` installs the hook).
- The type checks.
- The lint ratchet (`pnpm lint`): strict area imports, no word of the list that `BUILDER_PROJECT_NAMES` points at, and no test that asserts on source text. Counts in `scripts/eslint-baseline.json` only go down.
- The size ratchet (`node scripts/garden.ts check`): source lines, comment lines, test files, the bytes of these documents and of the MCP tool list, and unused exports stay at or below `scripts/size-baseline.json`. Lower it when you shrink something (`--lower`). A raise goes in the same commit, with the reason in the pull request.
- The tests the change affects, a package build and a boot of the server.

The gate does not compare guides. After a change to the engine, the compiler or the packager, run `node scripts/pinned_guides.ts check --base origin/main --projects <project-folder>` and `node scripts/played_cameras.ts check --projects <project-folder>` on a project you have: a guide and its cameras must come out unchanged unless the change means to move them.

## Documentation

Most code changes need no documentation change. The tool descriptions in `scripts/joins_mcp.ts` own the exact schema fields. Add no file catalogs, feature lists, plans or scratch files. Rewrite or delete stale text where it stands.
