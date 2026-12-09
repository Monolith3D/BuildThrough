# Contributing

Pull requests from anyone are welcome: fixes and new features alike. Ideas go to [Ideas](https://github.com/Monolith3D/BuildThrough/discussions/categories/ideas), bugs to an issue, and security reports to [SECURITY.md](SECURITY.md).

## Issues

- Report bugs with the bug form, one problem per issue, after searching open issues. Feature ideas start in [Ideas](https://github.com/Monolith3D/BuildThrough/discussions/categories/ideas).
- New bug reports get `bug` and `needs-triage` (unlabelled issues get `needs-triage` automatically). Maintainers triage them or add `needs more info`.
- Accepted Ideas become issues labelled `enhancement` and `accepted`, then `planned` when scheduled.
- Link finished issues with `Fixes #n`. Small obvious fixes need no issue.

The labels below apply to both issues and pull requests:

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
| `DO NOT MERGE` | Experimental pull request |

## Pull requests

- One problem per PR, branched from `main`, with a conventional title such as `fix(engine): a screw with a held nut no longer collides`.
- Label every PR from the table above (`fix` -> `bug`, `feat` -> `enhancement`, `docs` -> `documentation`, `perf` -> `performance`, `security` -> `security`). A workflow adds the matching label from the title, or `needs-triage` when none fits.
- Fill in the template: how you found it, what you ran on real data, and before/after pictures for visible changes. "Tests pass" is not evidence.
- Work done with any model is welcome, signed the way [AGENTS.md](../AGENTS.md) says.
- A maintainer may decline a pull request that follows these rules, and will say why.

## Checks

Set up once, then run the gate before pushing:

```sh
pnpm build
python3 -m venv .venv && . .venv/bin/activate && pip install -r scripts/ci/requirements.txt
pnpm exec playwright install chromium
node scripts/install_git_hooks.ts
node scripts/check.ts --affected origin/main
```

[AGENTS.md](../AGENTS.md) lists the gate and code rules and applies to people too.

Project regression tests live in `<project-folder>/checks/tests/` and run with `node scripts/run_js_tests.ts --projects <project-folder>`. Exact join checks need OpenCascade ([README](../README.md#author-a-guide)).
