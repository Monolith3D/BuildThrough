# Goals

BuildThrough turns a project's CAD into a 3D assembly guide that people follow in a browser.

## What it is for

- A builder chooses a configuration, follows the steps, and downloads the parts list and files of that build.
- An AI agent authors the guide from the CAD, and a person steers it by watching the guide play.
- It works for any project. The engine knows no project by name, and every project keeps its own data.
- A guide is checked against the CAD, so a part does not pass through another one on its way in.

## What it is not

- An editor to click a guide together in.
- A CAD program. Parts are changed in the project's own CAD.
- A place for project CAD, project geometry, hardware catalogues or project wording.

## What comes first

1. A guide, parts list or download that is wrong for a builder.
2. What stops a new project from getting its first guide.
3. Speed, and less code for the same result.

An issue labelled `planned` is scheduled, and one labelled `accepted` is wanted. New ideas start in [Ideas](https://github.com/Monolith3D/BuildThrough/discussions/categories/ideas).

## Cleanup

Once a week a maintainer runs `node scripts/garden.ts census --out <folder>`. It lists the test cases that catch none of the faults it puts into the code. At most one pull request then deletes them and nothing else, with proof that the remaining cases catch the same faults. `node scripts/garden.ts weeds` lists old branches and code that nothing uses.
