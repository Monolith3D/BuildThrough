# Authoring a guide

For the authoring agent (`joins_guide`). Disassemble CAD one removal per join from the rest. BuildThrough reverses removals into forward steps for live playback.

Core rules:

- **Overlap where the CAD seats a part is the design.** Inserts, threads, press fits, and clamped seats are intended. Never list, accept, or ask about them. Only travel hits beyond the seat are collisions.
- **Earlier decisions stand.** Read preferences (`joins_guide` with `dataset`), the knowledge folder, and join reasons first. Record join why on the join, project decisions in the knowledge folder.
- **Findings inform, never refuse.** Decide like a builder at a desk, record why, and keep moving (`unchecked` is never a pass).
- **Authority runs one way:** CAD, motion, cameras, text. Never flip or move a part to show a face.

## New project workflow

Only checkpoints 4, 5, and 7 block for confirmation. For other choices, pick the reversible option, log question, options, pick, and reason, and continue.

1. **Discover CAD.** Inspect STEP assemblies/parts (or CAD MCP). Report what exists, what is missing, and variant separation before writing files.
2. **Sources and assumptions.** Ask which local sources (docs, BOM, notes) you may read, log paths in the knowledge folder, and state assumptions. Never web-search without permission.
3. **Configurations.** Confirm options (variants, sizes, kits, add-ons), valid combinations, and part mapping.
4. **Matrix and import.** Run `node scripts/import_project.ts` (then `--promote`), edit `<project-folder>/model/decision_matrix.json`, re-import, and verify Configure and BOM. **Checkpoint:** Configure and BOM.
5. **Stages.** Propose stages in build order: bench units, then main-assembly installs. **Checkpoint:** stage list and order.
6. **Steps and motion.** Plan backwards ([Writing a stage](#writing-a-stage)), ground each unit (`rests`), and prove sweeps clear (`check`, `invariants`).
7. **Camera style.** Confirm cover angles, bench framing, projection, and zoom on key steps, log in the knowledge folder, and apply via `joins_camera`. **Checkpoint:** camera style.
8. **Iterate.** Run `build` for live playback, log steers, fix findings in batches, and repeat until clean.
9. **Walkthrough.** Verify desktop and phone: switch configs, check BOM counts/names, open a downloaded STEP file, and step every stage.

## Add-ons on mount seats

An add-on that fits at fixed points of a base, such as one set of parts at each of several fixed points, is placed at seats the base
declares.

- The base's decision matrix lists `seats`. Each has an `id`, an `at` position `[x, y, z]` in mm in the base's
  model, an optional `rotate` `[x, y, z]` in degrees and an optional `when` (fields to values, as on a row). A
  coordinate may follow a size: `{ "size": "build_x", "times": 0.5, "plus": 20 }`. An id may be listed once per set of
  choices, and the first entry whose `when` matches is the seat.
- The add-on's decision matrix has a `mount`: the `seats` it uses, the `stack` of its parts placed once per seat
  (globs matched against an occurrence id or an assembly path segment such as `Part:1`), and where that stack sits in
  its own model (`at`, `rotate`).
- When the stack's height follows the add-on's own options, give `anchors` instead of `at` and `rotate`: a list of
  `{ at, rotate, when }` over the add-on's fields, where the first match wins. The checker refuses a list that leaves a
  combination of those fields uncovered when the tree's rules allow it.
- In a combined build the stack is drawn at every seat the base's choices offer, and the BOM and downloads count one
  set per seat. The add-on's other parts are neither drawn nor counted. Shown alone, the add-on is unchanged.
- An add-on's `pin` sets its fields in a combined build. A field may instead follow a base field:
  `{ "from": "<base field>", "map": { "<base value>": ["<add-on value>"] } }`. Each base value needs an entry, and
  each entry is a list. The combined build rules out the add-on values its base value does not list, and any add-on
  option that would leave none of them. It hides values no entry lists.

## A partner as guide context

A pair file may list `assemble: [{ "project": "<guide>", "partner": "<project>" }]`. While that guide plays, the
partner is drawn, at its chosen size and place, only in steps that show a guide part the pair hides (its stand-in).
It is never a step, and the camera frames the guide's own parts. While the partner's guide plays, the project is left
out. Projects without an entry stay in view in every step.

To work on the partner's own parts, add `assets/<id>/asset.json` with
`{ "format": "monolith-scene-asset-v1", "id", "label", "project": "<partner>", "occurrences": ["occ_..."] }` and place it
from the smart objects document (`registration` maps the partner's frame onto the guide's, in mm). Load both project
folders to author. A join takes `occ_narr_<descriptor>_<occurrence>`, and `supplied` names the other members with
`in: "<descriptor>"`, so the unit moves as one piece. The parts are never listed or counted here. The partner leaves
them out, in all their variants, so they are not drawn twice.

An entry's `alone` is one build code of the partner, at the size the guide was modelled at. Opened without the partner,
the guide plays beside that build, which stays out of Configure, the parts list and the downloads.

## How the graph works

- **Rest:** the assembled machine (unjoined parts) and opening base. No chain starts from loose parts.
- **Join:** removes `inputs` outward (`how.dir`) from `base` (`rest`, part, or unit) to form `result`.
- **Unit:** removed whole, built on one bench face (`rests`, its camera floor), and installed whole.
- **Chapter:** a stage of joins played in `walk` order.

Plan backwards: the first removal is the last step. Insert deeper removals earlier via `{ "result": "rest" }` and rebase the consumer, or `move` with `after: "rest"`:

```json
[
  {"id":"bracket","chapter":"Bracket","base":{"part":"Bracket"},"rests":{"face":"BOTTOM","reason":"Largest flat face."},
   "inputs":[{"part":"Insert_M3*","how":{"kind":"place","dir":"axis","distance":15}}]},
  {"id":"fit_bracket","chapter":"Frame","base":{"result":"rest"},
   "inputs":[{"result":"bracket","how":{"kind":"place","dir":"+z","distance":60}}]}
]
```

## What a guide file holds

`build` writes one file for every build, never edited by hand. The decision matrix picks the parts, the file says what happens with them. What the guide draws itself is picked there too: a row lists it in `smartObjects` by its name in the guide (`belt|<join id>`), a stand-in scene as `asset|<descriptor>`.

- **`parts`**: every part once. A part that plays differently for some choices (`need`, `out`) is there once for each.
- **`lists`**: groups of parts by position, which everything else points at. `[4, -2]` is 4, 5, 6.
- **`pages`**: the steps. `shows` lies on the table, `lay` says where a part lies away from its place, `moves` what goes
  where and when, `view` is the camera. A page plays in every build that has a part it is about.
- **`carts`**: the units, with what each one holds from which page on.
- **`copies`**: parts of a page repeated at other places. **`sizes`**: the shifts of a build that is sized.

## Writing a stage

Backticked ops run via MCP or `node scripts/joins.ts '<request>'` (`node scripts/joins.ts serve` stays warm).

- **Inspect:** read notes, `graph` (`last` marks the unfinished chapter closest to assembled), `report`, `compile` (`write: false`), `inventory`, and batched geometry reads.
- **Plan and ground:** pick removal order, clear direction or pivot, and bench units. Check `rest-faces`: default to the largest stable footprint (or print-bed face for a lone printed part) with work reachable. Use `hand: true` only when no face is stable.
- **Write in batches:** write a stage in one `batch`, share values (`set-var`), stagger repeats, and set titles/cameras. Review blast radius (`stale`, `staleCameras`, `stageContinuity`), `motions`, `camera`, and lint.
- **Verify and build:** test fixes with `check` `propose`, then `check` until parts arrive `clear` or `accepted`. Writes, `check`, `gate`, and `build` scope spatially by default (`scope: "full"` sweeps all). Run `build` early.

## Collisions and acceptances

- **Travel hits:** early-leg hits mean wrong motion, hitting an earlier part means wrong order. Fix motion, pose, or order.
- **Local acceptance:** accept deliberate travel contact (liner, self-threading screw) on its join with a plain reason. Never accept unexplained hits.
- **Project-wide acceptance:** recurring soft-material contact (foam, insulation) is decided once via `set-acceptance`. Match variants in `covers`, and still fix motions driven through soft parts.

## Physical rules

- Fasten nuts straight away. Never carry, turn, or swing loose hardware, and keep loose parts on an upward face.
- Screws, nuts and units turn at the pitch of their metric name, as far as the CAD threads meet. A unit names its thread (`threadedInto`, `threadedOnto`). `how.thread` states only what name or CAD cannot.
- Fit spacers and inserts into printed parts during preparation.
- Keep supplied assemblies whole (`supplied`), pre-fitted parts with their parent (`with`), and omit modelling helpers with a reason.

## Cameras

A camera sets `view` (e.g. `FRONT+RIGHT+TOP`), `focus`, and `zoom` (4:3, 35 deg lens). Unset fields carry forward in the stage, or open from `home`.

- Set a camera only where direction, aim, or zoom changes. Show insertions from the entering side, never below the bench.
- Link repeated work to its first occurrence (`orientationLink`, exact or mirrored).
- Use `projection: "orthographic"` for gaps, flush edges, or single-axis offsets, perspective when two faces matter.
- A stage tile uses its cover step's end camera, else its last step.

## Released guides

- Released output is protected, not joins. Compare against live output or its approved pin. Differences stop the batch: keep both and report.
- Keep released cameras explicit and shared, and released turns as stored. Never alter ground or pose to match a released view.

## Collaboration and faults

- One writer per store. Others prove batches on a copy (`JOINS_STORE_DIR`) and hand them over.
- Authoring edits project data only. Report engine, source, or binding faults with a repro, fix them in their own PR ([.github/CONTRIBUTING.md](../.github/CONTRIBUTING.md)), and author around them.
