---
name: grill
description: Use before starting any non-trivial task, or when intent is ambiguous. Grill the request until done and verification are unambiguous.
---

# grill

The bottleneck is how clearly intent is expressed. Grill it before you build.

## Ask (yourself first, the human only if you cannot answer from context)

- What exactly is the outcome? What is explicitly out of scope?
- How will we **verify** it: which test, which command, which screen?
- What does the existing codebase already do for this? Is there a registered way? (`wololo recall "<topic>"`, read the feature folder.)
- What could go wrong: edge cases, migrations, one-way doors?
- What did earlier work learn? Learned skills you were given (this repo's and global ones) and the probes the gate runs on every page (`wololo probes`) are bugs and pitfalls found before, here or in other projects.

Gather your own context before asking: past sessions (`wololo recall`), the queue, the board, the code. Ask the human only what the data cannot answer, in one batch.

## Output

A short brief at the top of your task note (`wololo task note`): goal, non-goals, verification plan, risks, and **acceptance cases**: the behaviours that make it done, written as things a user does and sees. Include the non-obvious ones, and one for each learned skill or probe that applies ("an edit ends correctly when you click elsewhere", "Hebrew is shown right to left"). Write a failing test for each before building. Then build.
