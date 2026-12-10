# Authoring a guide

This document is for the AI agent authoring a guide. BuildThrough serves it through `joins_guide`. The person steering
the work needs only the README.

Author each stage by taking the assembled CAD apart, one removal per join. Every part starts in the rest, and
BuildThrough reverses each removal to play the steps in assembly order while a person steers from live playback.

Core rules:

- **Overlap where the CAD seats a part is the design.** Inserts, screw threads, press fits, and clamped seats are
  intended. Never list, accept, or ask about them. Only interference during travel, beyond the seat, is a collision.
- **Earlier decisions stand.** Read preferences, the knowledge folder (`joins_guide` with `dataset`), and join reasons
  before changing anything. Record join-level why on the join, and stage or project decisions in the knowledge folder.
- **Findings inform, they do not refuse.** Only malformed writes or stale revisions fail. Decide as a builder at a desk
  would, record why on the join, and keep going. Step states are `unchecked`, `checking`, `clear`, `collision`, or
  `accepted` (`unchecked` is never a pass).
- **Authority runs one way:** CAD, then motion, then cameras, then titles and text. Never flip or move a part to show a
  face.

## A new project, from CAD to a playable guide

Only the labelled checkpoints (steps 4, 5, and 7) block until the person steering confirms them. For other undecided
choices, take the reversible option and keep moving.

1. **Discover the geometry.** Read the CAD folder (STEP assemblies, subassemblies, loose parts) or your CAD tool's MCP.
   Report what exists, what is missing and how cleanly the CAD separates variants before you write any file.
2. **Ask for sources and state your assumptions.** Ask which local sources you may use (docs, BOM, README, release or
   build notes, a knowledge folder) and record their paths in the knowledge folder. List your assumptions about the
   design and the build style so wrong ones are corrected now. Offer a web search for similar designs or mechanisms if
   it would help, and never run one without explicit permission.
3. **Clarify configurations.** Confirm the options a builder chooses (variants, sizes, hardware kits, add-ons), which
   combinations are valid or exclusive, and which CAD parts belong to each.
4. **Write the decision matrix and import.** Run `node scripts/import_project.ts <project> --project-dir <project-folder>`,
   then `--promote`. Edit the seeded `<project-folder>/model/decision_matrix.json`, import again, and check in
   Configure that every choice swaps the right parts and fills the BOM. Checkpoint: Configure and the BOM.
5. **Lay out the stages.** Propose the stages in real build order: bench units, then installs on the main assembly.
   Checkpoint: the stage list and its order.
6. **Lay out the steps and the motion.** Plan each stage backwards from the assembled CAD as
   [Writing a stage](#writing-a-stage) says. Set each unit's ground (`rests`), group repeated hardware, and prove the
   sweeps clear with `check` and `invariants`.
7. **Agree the camera style.** Show the person a few key choices (cover angles, bench framing, orthographic or
   perspective, zoom), record what they confirm in the knowledge folder and apply it to the whole guide. Use
   `joins_camera` with `mode: "data"` for numeric framing, occlusion and coverage across every step, and `mode: "shots"`
   and `mode: "motion"` to look at the rendered key frames and tight motions yourself.
8. **Iterate until clean.** `build` so the person can play the guide in a browser. Record every steer on its join or in
   the knowledge folder, fix motion, camera and text findings in batches, and repeat until neither of you finds
   anything wrong.
9. **Walk through it as a builder.** Open the project in a browser on a desktop and a phone. Switch configurations,
   check BOM quantities and part names, download a STEP file and open it, and step through every stage for anything
   missing, mislabelled or wrong in the options, parts, downloads or text.

## How the graph works

- **The rest** is the assembled machine: everything no join removes, and the starting base the guide opens on. Every
  part starts in the rest, and no chain starts from loose parts.
- **A join** is one removal: its `inputs` come off a `base` (`rest`, a part, or an earlier unit) to form its `result`.
  `how.dir` points outward from the seat. Read forwards, it is one assembly step.
- **A unit** is taken off whole, built on a bench on one resting face (`rests`), and installed whole onto another join.
  Its resting face is also the floor its cameras stand on.
- **A chapter** is a run of joins shown as one stage. Steps play in `walk` order (dependency order, forward assembly
  order).

Planning runs backwards from the assembled CAD while `walk` plays the graph forwards. The first removal you plan is the
last step of the guide. Each deeper removal goes before it: base it on `{ "result": "rest" }` and rebase the join that
took the rest on it, or `move` it with `after: "rest"`. A bench unit's joins run before the join that installs its
result:

```json
[
  { "id": "bracket", "chapter": "Bracket", "base": { "part": "Bracket" },
    "rests": { "face": "BOTTOM", "reason": "Largest flat face." },
    "inputs": [{ "part": "Insert_M3*", "how": { "kind": "place", "dir": "axis", "distance": 15 } }] },
  { "id": "fit_bracket", "chapter": "Frame", "base": { "result": "rest" },
    "inputs": [{ "result": "bracket", "how": { "kind": "place", "dir": "+z", "distance": 60 } }] }
]
```

## Writing a stage

Backticked names are join ops. Send them through the MCP tools or `node scripts/joins.ts '<request>'`
(`node scripts/joins.ts serve` keeps one process warm).

- **Inspect first:** read the manuals, reviewer's notes, `graph` (`chapters` marks the unfinished chapter closest to the
  assembled machine as `last`), `report`, `compile` with `write: false`, `inventory`, and batched geometry reads before
  writing.
- **Plan removals and ground each unit:** decide what comes off first, which way it leaves (through the side touching
  nothing, a screw along its bore, a shared cylindrical face as a pivot), and whether it goes to the bench whole. Read
  `rest-faces`. Default to the largest stable footprint, or the print-bed face for a lone printed part, with the work
  reachable. Any other face needs a reason. Use `hand: true` only when no face is stable.
- **Write in batches:** put a stage's joins in one `batch`, stating every distance, clear spot, and hinged path, sharing
  repeated values (`set-var`), staggering repeated hardware, and adding titles and cameras. Read what the write flags as
  affected (`stale`, `staleCameras`, `stageContinuity`), then inspect `motions`, `camera`, and lint.
- **Verify and build:** try fixes with `check` `propose: [<writes>]` before writing, then `check` one configuration and
  every covered one. A stage is complete when every part of every covered configuration arrives `clear`, or `accepted`
  with a plain reason. Run `build` early so playback can be reviewed as soon as a stage works.

## Collisions and acceptances

- **Travel hits:** an early-leg hit means the motion is wrong. A wall from an earlier part means the order is wrong. Fix
  the motion, pose, or order.
- **Local acceptance:** accept a deliberate travel contact (a compressing liner, a self-threading screw) on its join,
  naming the finding and explaining why in plain words. Never accept a collision you do not understand.
- **Project-wide acceptance:** recurring contact across soft materials (foam, insulation) is decided once by the person
  steering via `set-acceptance`. Check `covers` in `graph` against part names and add patterns for differently named
  soft parts instead of writing per-join acceptances. Changing or removing it is the steering person's call. Project-wide
  rules have no depth limit, so still fix any motion driven straight through a soft part.

## Physical rules

- Load nuts and make the joint straight away. Never carry, turn, or swing a part with loose hardware in it.
- Screws inserted earlier travel with their part. Nothing passes through a part. Fasten a part before its unit is
  carried or turned, and keep loose pieces on an upward-facing surface.
- Fit spacers and inserts into printed parts during preparation.
- Keep supplied assemblies (a rail with its carriage, a fan, a board) whole (`supplied`), keep pre-fitted parts with their
  parent (`with`), and omit modelling helpers with a reason.
- Teach each distinct assembly once. Its copies appear beside it in one step.

## Cameras

A step's camera has three parts: a direction (`view`, a view-cube direction such as `FRONT+RIGHT+TOP`), the parts it
aims at (`focus`), and a zoom. BuildThrough fits the aimed-at parts at step start and end into a 4:3 frame with a 35
degree lens, then divides by the zoom. Unset fields carry over from the previous step in the same stage, and a stage's
first step without a `view` opens from the home view.

- Write a camera only where direction, aim, or zoom should change. Show every insertion from the entering side and never
  look from below the bench.
- Link repeated work to its first occurrence (`orientationLink`, exact or mirrored).
- Use `projection: "orthographic"` for a gap, flush edge, or single-axis offset, and perspective when two faces matter.
- A stage tile uses its cover step's camera at step end, else the stage's last step.
- A copies-only step writes no camera: if it starts a step, it keeps the prior direction at zoom 1 and frames what sits
  on the bench (or what it works on), then the next step returns to the earlier framing unless it writes its own. If it
  continues the prior step, it keeps that step's frame.

## Released guides

- Released output is protected, not the joins themselves. You may edit or rebind inherited joins for other
  configurations as long as every released configuration plays identically. Compare against the deployed guide the live
  site serves, never a local pin you recorded yourself. Any difference stops the batch: keep both versions and report
  it.
- Released steps keep their released camera, direction, and zoom as explicit shared cameras, and released free turns
  stay as stored with their finding. Never change a ground or pose to match a released view.

## Working with others and faults

- One writer per store. Anyone else proves a batch on a copy (`JOINS_STORE_DIR`) with the same checks and hands it to
  the writer.
- If a decision belongs to the person steering and has not been made, take the reversible option, note the question,
  options, pick, and reason, and keep moving.
- Authoring changes project data only. Report engine, source, or binding faults with the exact request that reproduces
  them, fix them in their own pull request ([.github/CONTRIBUTING.md](../.github/CONTRIBUTING.md)), and author around
  them meanwhile.
