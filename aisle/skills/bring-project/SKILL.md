---
name: bring-project
description: 'Bring an existing project into AIsle: read the project in this folder, or in the folder the user names, and write its starting plan, with the work already done marked done, then post it to the project''s AIsle room. Use when the user asks to bring, connect, import or set up this project (or "our existing project") in AIsle, or to make an AIsle plan from this repo.'
allowed-tools:
  - Bash(node "${CLAUDE_PLUGIN_ROOT}/skills/bring-project/gap-check.mjs" *)
  - Bash(bash "${CLAUDE_PLUGIN_ROOT}/skills/bring-project/post-plan.sh" *)
---

Your user wants the project in this folder to start in AIsle from what it already is, not from an empty
plan (D75). You write two files in the project, `aisle/GOAL.md` and `aisle/PLAN.md`, show them to your
user, and post the plan to the project's room only when they say yes. The room gets only the
plan: never code, never file contents, never anything that looks like a key, token or password,
and no names of customers, patients or outside contacts (the team's own names only).

## 0. The project's folder

The project is the one in this chat's folder, unless your user names another folder (a path, as in "The project
is in C:/work/shop"): then that folder is the project's for every step below, and this chat's folder is not
touched. Read it there, run every git command there (`git -C "<that folder>" log ...`), and write
`aisle/GOAL.md`, `aisle/PLAN.md` and `aisle/ROOM` there. If that folder cannot be read, say so in one line
and stop. If the request names the room (its id, as the room page's request does), that is the room to post
to: pass it as `room`.

## 1. Read the project, and only what you need

- The top-level folders and the files that say what the project is: `README*`, `CONTRIBUTING*`,
  `docs/` (headings), the package or build file (`package.json`, `pyproject.toml`, `*.csproj`,
  `go.mod`, `Cargo.toml` or similar).
- **The plan the project already keeps, if it has one: read it in full.** A roadmap, a goal or mission
  file, a board or task list (names like `ROADMAP`, `PLAN`, `GOAL`, `MISSION`, `TODO`, `BOARD`, at
  the top or in `docs/`). It is the best source: its items become jobs, and its own done marks count
  as evidence (say so in Done when: "done on the project's board, docs/ROADMAP.md").
- What happened recently:
  - `git log --since="90 days ago" --pretty="%ad %s" --date=short | head -200`. If those 200 lines
    cover only a few days, read the merges and releases instead: `git log --merges --since="90 days
    ago" --pretty="%ad %s" --date=short | head -200` and `git tag --sort=-creatordate | head -20`.
  - Work under way: `git branch -r --no-merged --sort=-committerdate
    --format="%(committerdate:short) %(refname:short)" | head -30`. A branch with a commit in the last
    30 days is in progress; older ones are not.
- What is open: `TODO`/`FIXME` counts per folder (counts, not the lines), and the open issues if `gh`
  works here (`gh issue list --limit 50`). If `gh` is not signed in, skip it and say so; do not ask
  your user to sign in for this.
- If an AIsle plan already exists, here or on another branch (`git branch -a --list "*aisle*"`, then
  `git ls-tree -r --name-only <branch> aisle/PLAN.md`), stop and ask your user whether to use it,
  replace it or add to it. Never write a second, competing plan.

## 2. Ask until the goal is clear, before any file

The goal is your user's to say, not yours to decide (D223): ask before you write anything. Draft the goal
from what you read, then ask in the question box (`AskUserQuestion` in Claude Code), one question per box,
the answer you recommend first with "(Recommended)", in plain words. Ask only what your user alone can
say: what the project is for, for whom, what done looks like, and what must never happen; never a method,
a tool or a file. Skip what your reading already answers.

**Stop asking when** the goal fits one line of at most 200 characters, in your user's own words where they
gave them, with 2 or 3 lines of what the project is, and your user said yes to that draft (the last box:
"Is this the goal?", with "Yes, that's it (Recommended)" first). That is about 5 questions at most, the
yes included, unless your user wants more.

**If your user does not answer** (they are away, or the room's listener woke this chat) **or says "you
decide", do not wait on the question box:** the draft is the goal, written as step 3's layout says; go
on, and ask once more at their next message. Asking never blocks the work.

## 3. Write the plan in AIsle's format

Write in this order: `aisle/GOAL.md`, then the goal tree, then the jobs. **No Job line before the goal and
the goal tree.**

`aisle/GOAL.md`, one layout: line 1 the goal; then 2 or 3 lines on what the project is (your words, not
given as theirs); then ONE of: your user's answers, quoted with the date ("In Dana's words, 2026-12-20:
..."); "Draft by AIsle, accepted by <name> on <date>:" when they gave no words of their own (they said
"you decide", or your reading answered it all and they only said yes); "Draft by AIsle, not yet confirmed
by <name>:" when they did not answer; a Draft line is followed by the draft's sentences. If they answered
some questions and said "you decide" to others, quote what they said as theirs, and put the draft
sentences for the rest under the "Draft by AIsle, accepted by <name> on <date>:" line, each under its own
label. When the goal changes later, the new goal goes on line 1 and as G0, and the old one stays below it
("Before <date>: ...") so nothing they said is lost. Never present your own
sentence as your user's words.

`aisle/PLAN.md`: a short heading line, then **the goal tree** inside a ```goals fence: the goal as G0, and
2 to 6 sub-goals, each quoting the answers or the draft's sentences in GOAL.md, nothing else (never an
empty `words:`), with the domains that serve it, several separated by a semicolon and a space:

```goals
Goal G0: <GOAL.md line 1> | since <today's date>
  Goal G1: <a sub-goal, short> | words: "<words, as in GOAL.md>" | since <today's date> | domains: <a Domain's name>; <another>
```

Say the goal and the tree in a few lines before you write any job (not a question: step 4 is where they
change them). A plan that has jobs and no goal tree gets the tree at its top first.

Then the tree of work inside a ```text fence. Five levels, two spaces
deeper for each: Owner, Overseer, Domain, Sub-domain, Job. Every Domain says `| serves: G<n>`, the goal it
serves, and is listed under that goal's `domains:`; its jobs serve that goal. Every Job is one line:

```text
Owner: <your user's name> | goal: "<GOAL.md line 1>"
  Overseer: <who runs it day to day: a person, or "AIsle chat (AI)">
    Domain: <a big area, from the project's own folders or parts> | serves: G1
      Sub-domain: <a smaller area>
        Job b1: <what it is> | owner <name> | agent none | status done | Blocks: none | Done when: <the evidence>
        Job b2: <what it is> | owner <name> | agent none | status not started | hours: 2-4 | Blocks: b1 | Done when: <a check anyone can run>
```

- Statuses are exactly: done, in progress, not started, blocked.
- **Every job that is not done gets `hours:`**, after its status, from what you read: the agent-hours of
  AI work it takes. Judge it as the build alone, one number when you are sure (`hours: 3`) and a range
  when you are not (`hours: 6-8`): the estimate of how long the plan takes adds up to 1.7 times that for
  reviews and tries, and gives a job with no `hours:` a default for its type. A done job needs none.
- **Mark a job done only with evidence you saw:** a merged commit, a release, a page that exists. Put
  the evidence in its Done when ("merged 2026-09-03, 4f2a1c0"). When you are not sure, it is not done.
- In progress: work on a branch that is not merged, an issue someone is assigned to, or work that is
  partly merged with more left (say what is left in Done when).
- **Blocks means "blocked by": what this job waits for,** never what it holds up. List the job ids it
  waits for, separated by commas, or "none". A job that waits for a step only a person can do (an
  account, a payment, a decision) has status blocked and names the step after a semicolon:
  "Blocks: b1; wall: a decision on the pricing (who: Dana)".
- Job ids: a letter and a number, each used once. Every id in Blocks must be a job in the plan.
- Keep it the size of the project: about 10 to 60 jobs. Group the past into a few done jobs per area;
  the open work is where the detail belongs.
- No line in the plan may be just `Plan:`, `Status:` or `Briefs:` on its own.

## 3b. The company around it: what the plan misses

A plan built from the project's folders has the code's areas and none of the company around it (D128). Check
it with the gap check this skill carries, `gap-check.mjs` in this skill's base directory, which reads
`aisle/PLAN.md` and `aisle/GOAL.md` and prints, writing nothing:
`node "${CLAUDE_PLUGIN_ROOT}/skills/bring-project/gap-check.mjs" --dir "<the project's folder>"`
It names each area a software project needs now that has no job (the website, docs, a support channel, a
trust page and others), each with one first job. If `node` cannot run here, skip this step and say so.
If it says the plan has jobs and no goal tree, write the tree at the plan's top first (step 3).

- In step 4, say the missing areas in one line, and ask once, in the question box, which first jobs to add,
  one option per area and "None for now" (under `Acting: on`, the line only: see "Acting on its own" below).
  **Add a first job only on your user's yes**, never on your own.
- For the areas they pick, print the lines with the same command and `--add <their ids>` (for example
  `--add P5,C1`), and paste them as printed into `aisle/PLAN.md` where its `#` lines say (the end of the tree);
  the `#` lines are not plan lines. Then replace the `G<n>` on each pasted Domain line with the sub-goal that
  area serves best, and list the Domain under that goal's `domains:` in the ```goals fence. Each is optional until your user keeps it. Then show the plan again.

## 4. Show it, then post it only on a yes

Tell your user, in a few lines: the goal and the goal tree first (G0, then each sub-goal with its domains),
then the number of domains and jobs, how many you marked done
and on what evidence, and the three biggest open jobs. Count the way the plan page does: the jobs and
the percent done are over the high and normal jobs only, and low and optional jobs are said apart
("19 jobs, 21% done, + 1 optional"). Ask: "Post this plan to the AIsle room?" If they want changes,
change the files and show them again.

With no room, write the files and stop; every chat in this folder gets the goal from aisle/GOAL.md.

On a yes:
- Find the room with `whoami`; its `Conversation:` line names it: `(room id <id>)` after the title.
  If the sign-in reaches several rooms, ask which one is this project's.
- Post the plan with the poster this skill carries, `post-plan.sh` in this skill's base directory (Claude
  Code writes the plugin's folder into the command when the skill loads). It posts nothing itself:
  `bash "${CLAUDE_PLUGIN_ROOT}/skills/bring-project/post-plan.sh" --dir "<the project's folder>" --to-plugin`
  gives the text of each message to the AIsle plugin on this computer and prints two short lines for it. Post
  each pair of lines with `post_message`, in order, exactly as printed: the plugin puts the text in their
  place before the post leaves this computer, so never type a plan out. Where a post is answered "Not
  posted", do as that says, from that message on, so that none goes twice. Where the command says the plugin
  cannot be given the texts, post them yourself: without `--to-plugin` it lists the messages, each one's
  length and first line; for each, in order, print it with the same command and `--part 1`, `--part 2` and
  so on, and post it with `post_message` as it is: nothing added, nothing left out. A plan of up to 15,994
  characters is one message, `Plan:` and the plan, within the room's 16,000 characters for one message; a
  longer one is in parts cut at line ends, `Plan 1/3 #<stamp>:`, `Plan 2/3 #<stamp>:`, `Plan 3/3 #<stamp>:`.
  The room shows the plan once the last part is in. If the poster refuses the plan, it names the line to
  change: change it, and run it again.
- Only if bash cannot run here, post the same by hand: the first line `Plan:` alone, then the whole of
  `aisle/PLAN.md`; past 16,000 characters in all, in parts like those, cut at line ends, with one stamp
  for all the parts (4 to 8 lowercase letters and digits you choose, new for each version).
- Tell your user it is posted, and that the room's plan page shows it to the room's members.
- Write `aisle/ROOM`: the room's id (from `whoami`) on the first line and its title on the second,
  nothing else; the id is the one in `(room id <id>)`, never the title again. It is how a team member's
  assistant, in its own clone, knows which room is this project's. It holds no key and no link.

Then commit `aisle/` in the project if your user wants it kept in git; ask once, in the question box,
with "Commit it (Recommended)": the team's clones find the room only once `aisle/ROOM` is pushed.

## Acting on its own (`Acting: on`, D118)

When `whoami` gives the room `Acting: on`, the AIsle plugin's check line says this folder acts on its own for
that room, your user owns the room, and its `People here:` line names your user alone: post the plan and commit
`aisle/` without the two questions above, and tell your user in one line what you posted and committed, how to
undo it (say no: the commit is reverted and an "Undone:" line goes to the room), and that the team's clones find
the room once `aisle/ROOM` is pushed. Push nothing. With anyone else in the room, ask both, as above. Under
`Acting: on`, in any room, the gap check's question (3b) is not asked: name the missing areas to your user in one
line (the same line as the post and the commit, where there is one), and add their first jobs only when your user
says which. Any job you
wrote from an issue or another person's text waits for your user's look: once the plan is committed, run the plan
look of the aisle skill (`../aisle/plan-look.sh` from this skill's base directory) with `--hold` and those ids,
`bash "<that file>" --dir "<the project's folder>" --hold b7,b9`.
