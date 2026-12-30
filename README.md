<h1 align="center">BuildThrough</h1>

<p align="center">Interactive 3D assembly guides made from a project's CAD, with configuration, a bill of materials and file downloads.</p>

<p align="center">
  <a href="https://build.monolith3d.xyz/#gantry"><strong>See it running</strong></a> ·
  <a href="docs/AUTHORING.md">Authoring</a> ·
  <a href=".github/CONTRIBUTING.md">Contributing</a> ·
  <a href="https://discord.gg/monolith3d">Discord</a>
</p>

<p align="center"><img src="docs/hero.webp" alt="A BuildThrough guide on a desktop and a phone" width="900"></p>

BuildThrough is two things:

- **A web guide for the people who build your project.** They open it in a browser, choose their configuration, step through the assembly in 3D and download the parts list and files. This is the only user interface.
- **A headless authoring toolkit for an AI agent.** There is no editor to click in. A coding agent takes your CAD apart through BuildThrough's tools (the `bt` command line), and you steer it by watching the guide play.

Monolith Builder runs on BuildThrough with its own theme. Yours can too.

> [!IMPORTANT]
> **Early version.** This is the first standalone release of the tool behind Monolith Builder. It was only just separated from the projects it was built for, and it needs hardening before it works smoothly for others. Expect rough edges.

## Run it

Needs Node.js 24 and pnpm. Authoring and the tests also need Python 3.11 or newer.

```sh
git clone https://github.com/Monolith3D/BuildThrough.git
cd BuildThrough
pnpm install --frozen-lockfile
pnpm build
node scripts/serve.ts --projects <project-folder>
```

Open http://127.0.0.1:8785/ and pick a project. To put your own name on it, pass `--theme <folder>`, where `<folder>/theme.json` holds `{ "name": "My Guides" }`.

A project folder is what BuildThrough creates when you import a project's CAD, which the next section does. Keep it wherever you keep the project. It is not part of this repository.

On Linux, history lives in `buildthrough` under `XDG_STATE_HOME` (default ~/.local/state). To keep earlier history, stop BuildThrough and move ~/.local/state/Monolith/Studio there as `buildthrough`, including `project-revisions`.

To select one checkout’s history folder outside the repository, set `MONOLITH_STUDIO_STATE_ROOT`.

## Author a guide

The agent takes the assembled CAD apart one removal at a time, and BuildThrough reverses each removal to play the steps in assembly order.

You need:

- **CAD that exports STEP.** Nothing is installed in the CAD program. If it has an MCP server of its own, connect that too, and the agent reads layout and intent from it.
- **An AI coding agent** that can run commands.
- **What you know about the project.** `bt guide <project>` tells the agent where the project's knowledge folder is. Put notes there as plain text or Markdown, or link the folder to the notes you already keep.

The agent measures the CAD with OpenCascade. Set it up once, and keep both settings in the shell that runs `bt`:

```sh
python3 -m venv .venv-occt
.venv-occt/bin/pip install -r scripts/ci/requirements-native.txt
export JOINS_OCCT_PYTHON="$PWD/.venv-occt/bin/python"
export JOINS_CAD_SOURCE_ROOT=<folder-for-imported-step-files>
```

1. Export the assembled project as STEP, one file or one per configuration.
2. Run `node bin/bt.mjs import <project> --project-dir <project-folder>`. The first run names the folder to put the STEP export in. With the export there, it shows what the import would make, and `node bin/bt.mjs apply <project> --promote --project-dir <project-folder>` writes the project. It then lists round parts that may be fasteners.
3. Open your agent in the BuildThrough folder, tell it to run `node bin/bt.mjs --projects <project-folder>`, and ask it to author the guide. It follows [docs/AUTHORING.md](docs/AUTHORING.md).

## Contributing

Pull requests are welcome: see [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md). Ideas go to [Discussions](https://github.com/Monolith3D/BuildThrough/discussions/categories/ideas).

## Licence

MIT ([LICENSE](LICENSE)). [NOTICE](NOTICE) lists third-party code. A project's geometry keeps the licence of its own repository, and a theme keeps the rights to its own name and marks.
