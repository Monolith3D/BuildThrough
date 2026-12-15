# Agents

Read [README.md](README.md), [docs/AUTHORING.md](docs/AUTHORING.md) before authoring a guide, and [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) before opening a PR. Never open a PR unless asked.

Write every issue and PR for a human reader first: plain title and 1 to 2 plain-English sentences stating what it solves and how, with no internal jargon. End every issue, PR, and comment with one attribution line naming only the model, for example `Written by <Model> on behalf of <handle>`.

Fix causes at their owner: one owner per concept, no second path beside the old one, no new finding code or exception list for a symptom. Delete unneeded code. State measured before/after times for speed claims.

## Checks

Pass `node scripts/check.ts --affected origin/main` before pushing. After engine, compiler, or packager changes, also run `node scripts/pinned_guides.ts check --base origin/main --projects <dir>` and `node scripts/played_cameras.ts check --projects <dir>`.
