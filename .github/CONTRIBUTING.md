# Contributing

Pull requests from anyone are welcome: fixes and new features alike. An idea that is not code yet goes to [Ideas](https://github.com/Monolith3D/BuildThrough/discussions/categories/ideas), a bug to an issue, and a security problem follows [SECURITY.md](SECURITY.md), never a public issue.

## Issues

- Report a bug with the bug form, one problem per issue, after searching the open ones. Ideas and feature requests start in [Ideas](https://github.com/Monolith3D/BuildThrough/discussions/categories/ideas), not in issues.
- A new bug report gets `bug` and `needs-triage`. A maintainer removes `needs-triage` once it is confirmed and sorted, or adds `needs more info` and says what is missing.
- A feature request a maintainer takes up from Ideas becomes an issue labelled `enhancement` and `accepted`, and `planned` once it is scheduled.
- A pull request that finishes an issue says `Fixes #n`. A small fix for an obvious bug needs no issue.

| Label | Meaning |
| --- | --- |
| `bug` | Something is broken or behaving incorrectly |
| `enhancement` | A requested improvement or new capability |
| `documentation` | The documents need a change |
| `question` | Further information is requested |
| `performance` | Speed or memory use |
| `security` | A security fix. Reports themselves go through [SECURITY.md](SECURITY.md) |
| `needs-triage` | Waiting for a maintainer's first look |
| `needs more info` | Waiting on the reporter |
| `accepted`, `planned` | A feature request taken up, then scheduled |
| `duplicate`, `invalid`, `wontfix` | Closed without work, with the reason in a comment |
| `good first issue`, `help wanted` | Open for anyone to pick up |
| `DO NOT MERGE` | An experimental pull request |

## Pull requests

- One problem per pull request, on a branch from `main`, with a plain conventional title such as `fix(engine): a screw with a held nut no longer collides`.
- Fill in the template: how you found the problem, what you ran on real data and what you saw, and before and after pictures for a visible change. "Tests pass" is not evidence.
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

[AGENTS.md](../AGENTS.md) lists what the gate enforces and how the code stays healthy. It applies to people too.

A project keeps its own regression tests in `<project-folder>/checks/tests/`, and `node scripts/run_js_tests.ts --projects <project-folder>` runs them along with BuildThrough's. Exact join checks need OpenCascade, set up as the [README](../README.md#author-a-guide) shows.
