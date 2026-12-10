# Contributing

Pull requests from anyone are welcome. Ideas go to [Ideas](https://github.com/Monolith3D/BuildThrough/discussions/categories/ideas), bugs to an issue, and security reports to [SECURITY.md](SECURITY.md).

Write every issue and PR for a human reader first: plain title and 1 to 2 plain-English opening sentences stating what is broken or missing and how it is solved, before file paths or code details.

## Issues

- Report bugs with the bug form, one problem per issue, after searching open issues. Feature ideas start in [Ideas](https://github.com/Monolith3D/BuildThrough/discussions/categories/ideas).
- New bug reports get `bug` and `needs-triage` (unlabelled issues get `needs-triage` automatically). Maintainers triage them or add `needs more info`.
- Accepted Ideas become issues labelled `enhancement` and `accepted`, then `planned` when scheduled.
- Link finished issues with `Fixes #n`. Small obvious fixes need no issue.

| Label | Meaning |
| --- | --- |
| `bug` | Broken or incorrect behaviour |
| `enhancement` | Improvement or new capability |
| `documentation` | Documentation change |
| `question` | More information requested |
| `performance` | Speed or memory use |
| `security` | Security fix (report privately via [SECURITY.md](SECURITY.md)) |
| `needs-triage` | Needs maintainer triage |
| `needs more info` | Waiting on the reporter |
| `accepted`, `planned` | Accepted feature, then scheduled |
| `duplicate`, `invalid`, `wontfix` | Closed without work, reason in comment |
| `good first issue`, `help wanted` | Open for anyone to pick up |

## Pull requests

- One problem per PR from `main`, with a plain-English conventional title stating the user-visible outcome (e.g. `fix(joins): spring clips no longer fail collision checks on earlier path segments`).
- Keep this repo engine-only: never commit project CAD, project geometry, hardware catalogs, or project rules/copy. Read external project data and use synthetic fixtures.
- PRs carry both type labels (`fix` -> `bug`, `feat` -> `enhancement`, `docs` -> `documentation`, `perf` -> `performance`, `security` -> `security`, or `needs-triage`) and diff-size labels (`size:XS` to `size:XXL`, excluding tests in mixed PRs), applied automatically, plus review labels (`needs-rebase`, `DO NOT MERGE`).
- Fill in the template: plain-English problem and fix first, real-data verification, and before/after pictures for visible changes. "Tests pass" is not evidence.
- Frontier models are preferred for agent-authored changes, signed as [AGENTS.md](../AGENTS.md) says. A maintainer may decline any PR and will say why.

## Checks

```sh
pnpm build
python3 -m venv .venv && . .venv/bin/activate && pip install -r scripts/ci/requirements.txt
pnpm exec playwright install chromium
node scripts/install_git_hooks.ts
node scripts/check.ts --affected origin/main
```

[AGENTS.md](../AGENTS.md) lists the gate and code rules and applies to people too. Project tests live in `<project-folder>/checks/tests/` (`node scripts/run_js_tests.ts --projects <project-folder>`). Exact join checks need OpenCascade ([README](../README.md#author-a-guide)).
