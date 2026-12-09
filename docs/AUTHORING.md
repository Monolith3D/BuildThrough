# Authoring a guide

This document is addressed to the AI agent that authors the guide. BuildThrough serves it through `joins_guide`. The
person steering the agent needs only the README.

You author an assembly guide by taking the assembled CAD apart. Each removal is a join in the project's join graph.
BuildThrough compiles the graph and plays it backwards as the guide. A person steers you from that playback.

Four rules come first:

1. **Overlap where the CAD seats a part is the design.** A heat-set insert in its pocket, a screw in its thread, a press
   fit and a clamped seat are intended. Never list, accept or ask about them. Only interference during travel, beyond
   the seat, is a collision.
2. **Earlier decisions stand.** Read the project's preferences, its knowledge folder and the reasons on its joins before
   you change anything. Do not decide them again.
3. **A finding informs, it does not refuse.** Decide as a builder at a desk would, record why on the join and keep going.
4. **Write down what you learn, the same day.** Why a join is the way it is goes on the join. Why a stage or the project
   is the way it is, and every steer you are given, goes in the project's knowledge folder. `joins_guide` with `dataset`
   names that folder and returns the preferences.

## The model

- **The rest** is the assembled machine. Every part starts there.
- **A join** is one removal. Its parts come off a base: the rest, a part, or a unit taken off earlier.
- **A unit** is something taken off whole and then taken apart further. It lies on a bench on one face, and that face is
  also the ground its cameras stand on.
- **A chapter** is a run of joins that the reader sees as one stage. The reader's steps are derived from the joins, in
  reverse order.
- **Authority runs one way:** CAD, then disassembly and motion, then cameras, then titles and text. Nothing downstream
  changes anything upstream. Never flip or move a part to show a face.
- **Every step has a state:** `unchecked`, `checking`, `clear`, `collision` or `accepted`. `unchecked` is never a pass.
- **A write is refused only when it is malformed or names an old revision.** Everything else is stored and answered
  with findings.

## The loop

Names in backticks are join operations. Send them through the MCP tools or `node scripts/joins.ts '<request>'`
(`node scripts/joins.ts serve` keeps one process warm).

1. **Read what exists.** The knowledge folder, the manuals, the reviewer's notes, then `graph`, `report` and `compile`
   with `write: false`.
2. **Read the geometry before you write.** `inventory`, your CAD tool's own MCP if you have one, and the geometry reads,
   batched in one call.
3. **Plan the removals.** Take the unfinished chapter that `chapters` marks `last`: the one closest to the assembled
   machine. Decide what comes off first, which way it leaves (through the side where it touches nothing, a screw along
   its bore, a shared cylindrical face as a pivot) and whether it goes to the bench whole.
4. **Rest each unit on one face.** Read `rest-faces`. Default to the largest footprint, or to the print bed face of a
   lone printed part, with the work reachable. Any other face needs a reason. Use `hand: true` only for work held in the
   air because no face is stable.
5. **Write the stage in one `batch`.** State every distance, clear spot and hinged path. Share repeated values through
   `set-var`, stagger repeated hardware, and add titles and cameras. Read what the write says it affected.
6. **Look.** `motions`, then the `camera` shots of every step you changed and every camera the write made stale, then
   the lint.
7. **Fix everything you found in one batch.** Try it with `check` and `propose` first.
8. **Measure.** `check` one configuration, then every covered one. You are done when every part of every covered
   configuration arrives in a step that is `clear`, or `accepted` with a reason a reader understands.
9. **Build and hand over.** `build` makes the guide playable. A chapter that plays with its findings listed is worth
   more than a complete measurement of a chapter nobody authored.

## Collisions and acceptances

- A hit in an early leg of a motion means the motion is wrong. A wall made by a part placed earlier means the order is
  wrong. Fix the motion, the pose or the order.
- A collision that is known and by design (a liner that compresses, a screw cutting its own thread) is accepted on its
  join, naming the finding and saying why in plain words. Never accept a collision you do not understand.
- Contact that is by design everywhere (foam and insulation give under whatever presses on them) is decided once by the
  person steering and recorded once with `set-acceptance`. Check its `covers` list in `graph` against the part names,
  and add a pattern for a soft part named differently. Write no join acceptance for contact it already covers. Changing
  or removing it is the steering person's call.
- A project-wide acceptance has no depth limit, so a part driven straight through foam is accepted too. Fix that motion
  anyway.

## Physical rules

- Load nuts and make the joint straight away. Never carry, turn or swing a part with loose hardware in it.
- Screws inserted earlier travel with their part. Nothing passes through a part. No part is flipped to make a motion
  work.
- Fasten a part before its unit is carried or turned. Loose pieces sit on a face that points up.
- Spacers and inserts go into printed parts during preparation.
- A supplied assembly (a rail with its carriage, a fan, a board) stays whole (`supplied`). Parts fitted before this guide
  stay with their part (`with`). A modelling helper is omitted, with a reason.
- Teach each distinct assembly once. Its copies appear beside it in one step.

## Cameras

A step's camera has three parts: a direction (`view`, a direction of the view cube), the parts it aims at (`focus`) and
a zoom. The Builder fits the aimed-at parts, at the step's start and at its end, into a 4:3 picture with a 35 degree
lens, then divides by the zoom. Nothing else moves the camera.

Each of the three comes from the step if it is written there, else from the step before it in the same stage. A stage
whose first step writes no direction opens from the home view.

- Write a camera where the direction, the aim or the zoom should change. Leave a step blank to carry on.
- Show every insertion from the side the part enters. Never look from below the bench.
- Work that repeats elsewhere links to the camera of its first occurrence (`orientationLink`, exact or mirrored).
- `projection: "orthographic"` suits a gap, a flush edge or an offset along one axis. Anything that needs two faces
  reads better in perspective.
- A stage's tile shows its cover camera at the end of the cover's step, else the stage's last step.
- A step that only adds copies has no camera to write. If it starts its own step, it keeps the direction before it at
  zoom 1 and frames everything it shows on the bench, else what it works on. The step after it returns to the earlier
  zoom and aim unless it writes its own. If it continues the step before it, it keeps that step's frame.

## A project with a released guide

- What is protected is the released output, not the joins. You may edit or rebind an inherited join for other
  configurations as long as every released configuration plays the same. After each batch, compare against the deployed
  guide (the packaged sequence the live site serves), never against a pin you recorded yourself. A difference stops the
  batch: keep both versions and report it.
- A released step keeps its released camera, direction and zoom, written as an explicit camera that its other
  configurations share. A released free turn stays as stored, with its finding. Never change a ground or a pose to
  match a released view.

## Working with others and with faults

- One writer per store. Anyone else proves a batch on a copy of the store (`JOINS_STORE_DIR`) with the same checks and
  hands it to the writer.
- When a decision belongs to the person steering and they have not made it: take the reversible option, note the
  question, the options, your pick and why, and keep going.
- Authoring changes project data only. Report a fault in the engine, a source or a binding with the exact request that
  shows it, fix it in its own pull request ([.github/CONTRIBUTING.md](../.github/CONTRIBUTING.md)) and author around it
  meanwhile.
