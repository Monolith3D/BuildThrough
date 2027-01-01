<!--
Read .github/CONTRIBUTING.md first. One problem per pull request, drafts included.
Title: a plain-English conventional commit title describing the visible outcome, such as
"fix(joins): spring clips no longer fail collision checks on earlier path segments".
Avoid internal jargon in the title and opening sentences.
-->

## Problem

<!-- 1 to 2 plain-English sentences a human can read without knowing internal symbols: what is broken or missing, and what it looks like to a user or author. -->

## Change

<!-- 1 to 2 plain-English sentences explaining how this solves the problem before listing code details or file paths. -->

<!--
Walk docs/capabilities.tsv on a deployed guide for reader changes. Add new capabilities
with a test file and case name, or mark Unproven and explain the gap. Give each bt
command one row and cite a test of the command or its handler. A fixture alone
leaves shipped use Unknown. Keep Unused rows until explicitly retired.
Run node --test scripts/ci/capabilities.test.ts. To retire a row or its proof, remove
it visibly, explain the impact and ask a maintainer to approve the loss by applying
capability-removal-approved. Verify identical outputs before deleting unlisted code.
-->

## How it was found

<!-- Where it showed up: the project, configuration and step, or the command and what it printed. For a feature, what you were trying to do. -->

## Verification

<!-- What you ran on real data and what you saw. "Tests pass" is not evidence. Say what you could not check.
A change to what a bt command says or takes comes with the authoring evaluation before and after it (scripts/authoring_eval.ts). -->

## Before and after

<!-- For a visible change, screenshots before and after, and a short video when motion or timing matters. Upload them
to this pull request and never commit them. Write "No visible change" otherwise. -->

## Linked issue or discussion

<!-- The issue or discussion this answers, as "Fixes #123" or a link. Write "None" otherwise. -->

<!-- Attribution (if written by a model): Written by <Model> on behalf of <handle> -->
