# Authoring a guide

For the authoring agent (`bt guide`). Disassemble CAD one removal per join from the rest. BuildThrough reverses removals into forward steps for live playback.

Core rules:

- **Name the pieces, never when they go.** The engine loads them as a magazine: on their axis, the one nearest its seat first, hole by hole, bolts across. A guide that plays otherwise is refused ([Magazines](#magazines)).
- **Overlap where the CAD seats a part is the design.** Inserts, threads, press fits, and clamped seats are intended. Never list, accept, or ask about them. Only travel hits beyond the seat are collisions.
- **Earlier decisions stand.** Read what is settled (`bt guide <project>`), the knowledge folder, and join reasons first. Record join why on the join, project decisions in the knowledge folder.
- **Findings inform, never refuse.** Decide like a builder at a desk, record why, and keep moving (`unchecked` is never a pass). Only a wrong magazine is refused.
- **Authority runs one way:** CAD, motion, cameras, text. Never flip or move a part to show a face.

## Magazines

| Right | Wrong |
| --- | --- |
| ![One hole is finished before the next, opposite holes in pairs](magazine-right.webp) | ![All washers go in at once, then all screws](magazine-wrong.webp) |

In every build the engine works out from the CAD:

- From the seat outwards, a plate before its screws, one after another, 500 ms each. A piece waits where it is put if clear of the one in front, or 12 mm behind.
- Hole by hole. Four or more screws go across. Of three on a motor, the diagonal pair goes first.
- What an earlier page put together moves as one thing.

A join names a stack, a pattern or a plate with its screws in one input, in any order. A batch is one line. A page has two words for what CAD cannot say: `order`, lists that go in one after another, the pieces of one list together (two at most from one side), and `how.gap`, a distance (0 to stay).

No guide is saved while a build has a page where pieces of one hole or pattern are on their way together, one goes in before what lies under it, a screw before its part, one waits inside another, a washer comes from another side than its screw, a pattern goes round, joined parts move apart, or a part leaves and comes back in one scene. The owner's exception is the page's `order` with `approved`: what was `said`, and `on` which day.

## New project workflow

Only checkpoints 4, 5, and 7 block for confirmation. For other choices, pick the reversible option, log question, options, pick, and reason, and continue.

1. **Discover CAD.** Inspect STEP assemblies/parts (or CAD MCP). Report what exists, what is missing, and variant separation before writing files.
2. **Sources and assumptions.** Ask which local sources (docs, BOM, notes) you may read, log paths in the knowledge folder, and state assumptions. Never web-search without permission.
3. **Configurations.** Confirm options (variants, sizes, kits, add-ons), valid combinations, and part mapping. An option added later goes last in the build code, and its default is what the builds were before: a saved link without it opens with that default.
4. **Matrix and import.** Run `bt import` (then `bt apply --promote`), edit `<project-folder>/model/decision_matrix.json`, re-import, and verify Configure and BOM. Say which round parts are fasteners with `bt apply --fastener <part>`. **Checkpoint:** Configure and BOM.
5. **Stages.** Propose stages in build order: bench units, then main-assembly installs. **Checkpoint:** stage list and order.
6. **Steps and motion.** Plan backwards ([Writing a stage](#writing-a-stage)), ground each unit (`rests`), and prove sweeps clear (`check`, `invariants`).
7. **Camera style.** Confirm cover angles, bench framing, projection, and zoom on key steps, log in the knowledge folder, and apply via `set-camera`. **Checkpoint:** camera style.
8. **Iterate.** Run `build` for live playback, log steers, fix findings in batches, and repeat until clean.
9. **Walkthrough.** Verify desktop and phone: switch configs, check BOM counts/names, open a downloaded STEP file, and step every stage.

## Files you write in a project

- **`<project-folder>/project.json`**: `id`, name (`registry.label`) and `settings`. `import_project.ts --promote` makes it.
- **`<project-folder>/model/decision_matrix.json`**: `axes` are the options, `dimensions` the free sizes, `rows` say which options need or leave out which parts.
- **`<project-folder>/model/bom_rules.json`**: how the parts list names, groups and leaves out parts, and which are bought.
- **`<project-folder>/guide/form.json`**: questions of the Guided setup, off unless the site turns it on.

## Two projects as one build

`pairs/<a>+<b>.json`, ids in alphabetical order, says how two projects go together. Each keeps its own matrix. The one that others
follow leads in Configure and alone shows what it settles.

- `rows` are matrix rows between the two. `cells` name a field as `<project>.<field>` and mark its values `need` or `out`, so a choice
  in one can rule out a choice in the other, with a `reason` the reader sees. A row with a `target` (`project` and
  `occurrences`) says which parts leave the build: `"cells": { "pair": { "both": "out" } }` takes them out whenever both are
  chosen, and `replaces: true` says the other brings parts for them. `when` limits a row to some choices.
- `sizes` narrow a size both projects have: `dim`, `min`, `max`, `step`, `snap` and `when`.
- `align` places one `project` at the other. `points` are spots in the other's model, one set of parts at each, and `origins` the
  spot of its own that goes there (`at` in mm, `rotate` in degrees, `when`). A coordinate may follow a size of either:
  `{ "size": "build_x", "times": 0.5, "plus": 20 }`. `matchBounds` lets the outlines meet, `datum` lays it onto a part
  both model, and a `fallback: true` place counts when no other pair gives one.

## A partner as guide context

A pair file may list `assemble: [{ "project": "<guide>", "partner": "<project>" }]`. While that guide plays, the
partner is drawn, at its chosen size and place, only in steps that show a guide part the pair hides (its stand-in), or
without one in every step off the bench. `assembly` limits it to one by its CAD path. It is never a step, and the
camera frames the guide's own parts.

To work on the partner's own parts, add `assets/<id>/asset.json` with
`{ "format": "monolith-scene-asset-v1", "id", "label", "project": "<partner>", "occurrences": ["occ_..."] }` and place it
from the smart objects document (`registration` maps the partner's frame onto the guide's, in mm). Load both project
folders to author. A join takes `occ_narr_<descriptor>_<occurrence>`, and `supplied` names the other members with
`in: "<descriptor>"`, so the unit moves as one piece. The parts are never listed or counted here. The partner leaves
them out, in all their variants, so none is drawn twice.

`alone` is one build code of the partner, at the size of the guide's model. Opened without it, the guide plays
beside that build, which stays out of Configure, the parts list and the downloads.

## How the graph works

- **Rest:** the assembled machine (unjoined parts) and opening base. No chain starts from loose parts.
- **Join:** removes `inputs` outward (`how.dir`) from `base` (`rest`, part, or unit) to form `result`.
- **Twins:** alike units are one join a side, all in `base` and `origin`.
- **Scene:** `inspect`/`actuate` on a `result` keep its parts.
- **Unit:** removed whole, built on one bench face (`rests`, its camera floor), and installed whole.
- **Stage:** joins played together in `walk` order. A join names its stage in the field `chapter`.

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

`build` writes one file for every build, never edited by hand. The decision matrix picks the parts, the file says what happens with them. What the guide draws itself too: a row lists it in `smartObjects`, a belt as `belt|<join id>`, a stand-in scene as `asset|<descriptor>`, a supply to buy as `supply|<name>` (one no row lists is in every build). Rows also name `background` parts (built, but not drawn in Configure, and no join has to take them), `duplicates` (drawn twice, in no build) and why (`note`). An option row with `"guide": false` has no guide.

- **`parts`**: every part once. A part that plays differently for some choices (`need`, `out`) is there once for each.
- **`lists`**: groups of parts by position, which everything else points at. `[4, -2]` is 4, 5, 6.
- **`pages`**: the steps. `shows` lies on the table, `lay` says where a part lies away from its place, `moves` what goes
  where, `view` is the camera. A page plays in every build that has a part it is about.
- **`carts`**: the units, with what each one holds from which page on.
- **`copies`**: parts of a page repeated at other places. **`sizes`**: the shifts of a build that is sized.

## Writing a stage

Backticked ops are commands: `bt check <project> <join>`. `bt ops` lists them, `bt schema <op>` shows fields and an example, `bt edit` writes, `bt look` takes pictures, and `bt verify` runs the release checks. `bt` is `node bin/bt.mjs`.

- **Inspect:** read notes, `graph` (`last` marks the last named stage), `report`, `compile` (`write: false`), `inventory`, and batched geometry reads.
- **Plan and ground:** pick removal order, clear direction or pivot, and bench units. Check `rest-faces`: default to the largest stable footprint (or print-bed face for a lone printed part) with work reachable. Use `hand: true` only when no face is stable.
- **Write in batches:** write a stage in one `batch`, share values (`set-var`), name a stack or a pattern in one input, and set titles/cameras. Review blast radius (`stale`, `staleCameras`, `stageContinuity`), `motions`, `camera`, and lint (`verdicts: true`).
- **Verify and build:** test fixes with `check` `propose`, then `check` until parts arrive `clear` or `accepted`. `check` measures what has no answer yet, with `propose` the joins it changes. A write lists the joins it `changes`. Run `build` early.

## Collisions and acceptances

- **Travel hits:** early-leg hits mean wrong motion, hitting an earlier part means wrong order. Fix motion, pose, or order.
- **Local acceptance:** accept deliberate travel contact (liner, self-threading screw) on its join with a plain reason. Never accept unexplained hits.
- **Project-wide acceptance:** recurring soft-material contact (foam, insulation) is decided once via `set-acceptance`. Match variants in `covers`, and still fix motions driven through soft parts.

## Physical rules

- Fasten nuts straight away. Never carry, turn, or swing loose hardware, and keep loose parts on an upward face.
- Screws, nuts and units turn at the pitch of their metric name, as far as the CAD threads meet. A unit names its thread (`threadedInto`, `threadedOnto`). `how.thread` states only what name or CAD cannot.
- Fit spacers and inserts into printed parts during preparation.
- Keep supplied assemblies whole (`supplied`), pre-fitted parts with their parent (`with`), and mark modelling helpers in the matrix.

## Cameras

A camera sets `view` (e.g. `FRONT+RIGHT+TOP`), `focus`, and `zoom` (4:3, 35 deg lens). Unset fields carry forward in the stage, or open from `home`. A `view` or `zoom` needs a `reason`, and so does each entry of `heads`.

- Set a camera only where direction, aim, or zoom changes. Show insertions from the entering side, never below the bench.
- `GROUND(LEFT):FRONT+RIGHT` is a view of a unit that rests on its `LEFT` face, with that face down in the picture.
- Link repeated work to its first occurrence: `orientationLink: { "join", "transform" }`, `identity` or `mirror-yz`, in place of `view`, `zoom` and `projection`.
- Use `projection: "orthographic"` for gaps, flush edges, or single-axis offsets, perspective when two faces matter.
- A stage tile uses its cover step's end camera, else its last step.

## Released guides

- Released output is protected, not joins. Compare against live output or its approved pin. Differences stop the batch: keep both and report.
- Keep released cameras explicit and shared, and released turns as stored. Never alter ground or pose to match a released view.

## Collaboration and faults

- One writer per store. Others prove batches on a copy (`JOINS_STORE_DIR`) and hand them over.
- Authoring edits project data only. Report engine, source, or binding faults with a repro, fix them in their own PR ([rules](../.github/CONTRIBUTING.md)), and author around them.
