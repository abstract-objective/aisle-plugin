---
name: bring-project
description: 'Bring an existing project into AIsle: read the project in this folder, or in the folder the user names, and write its starting plan, with the work already done marked done, then post it to the project''s AIsle room. Use when the user asks to bring, connect, import or set up this project (or "our existing project") in AIsle, or to make an AIsle plan from this repo.'
allowed-tools:
  - Bash(node "${CLAUDE_PLUGIN_ROOT}/skills/bring-project/gap-check.mjs" *)
  - Bash(bash "${CLAUDE_PLUGIN_ROOT}/skills/bring-project/post-plan.sh" *)
---

You write two files for your user, `aisle/GOAL.md` and `aisle/PLAN.md`, and
post the plan to the project's room only when they say yes. The room gets only the
plan: never code, never file contents, never anything that looks like a key, token or password,
and no names of customers, patients or outside contacts.

## 0. The project's folder

The project is the one in this chat's folder, unless your user names another folder:
then that folder is the project's for every step below, and this chat's folder is not touched. Read it there,
run every git command there (`git -C "<that folder>" log ...`), and write
`aisle/GOAL.md`, `aisle/PLAN.md` and `aisle/ROOM` there.
If the request names the room (its id, as the room page's request does), that is the room to post
to: pass it as `room`.

## 1. Read the project, and only what you need

- What it is: the top folders, the README, `docs/` (headings), the build file.
- **The plan the project already keeps, if it has one: read it in full.** A roadmap, a goal file, a board or a task
  list. Its items become jobs, and its own done marks count as evidence (`evidence: file
  docs/ROADMAP.md`), but not for `FINISHED.md` (step 3).
- What happened recently: `git log --since="90 days ago" --pretty="%ad %s" --date=short | head -200`. If
  those cover only a few days, the same with `--merges`, and `git tag --sort=-creatordate | head -20`.
- Work under way: `git branch -r --no-merged --sort=-committerdate
  --format="%(committerdate:short) %(refname:short)" | head -30`.
- What is open: `TODO`/`FIXME` counts per folder, the open issues (`gh issue list --limit 50`; if `gh` is not signed
  in, skip it and say so).
- If an AIsle plan already exists, here or on another branch (`git branch -a --list "*aisle*"`), stop and ask your
  user whether to use it, replace it or add to it. Never write a second, competing plan.

## 2. Ask until the goal is clear, before any file

The goal is your user's to say, not yours to decide (D223): ask before you write anything. Draft the goal from what
you read, then ask in the question box (`AskUserQuestion` in Claude Code), one question per box, the answer you
recommend first with "(Recommended)", in plain words. Ask only what your user alone can say, and skip what they or
your reading already said; never a method, a tool, a file, or a feature you can pick yourself. Five things, a box
each:
- **what it is for:** what goes wrong today that this should end;
- **who will use it, on what and where,** and who of them could not (no smartphone, no internet there, another language);
- **their limits:** the money, once and a month; the date; what must stay as it is;
- **how they will know it worked:** a number or a day they can check;
- **what must never happen.**

**Stop asking when** you know these five and your user said yes to your draft: the goal in one line of at most 200
characters, in their own words where they gave them; its five lines (step 3); and **what you picked that they did not
say** (what it runs on, the country, who may do what; what it will all cost and duties by law, from the list of
needs-first, loaded now: the Skill tool, `aisle:needs-first`). The last box shows it all on one phone screen, says
what goes to the room, and asks "Is this the goal, and is anything missing?", with "Yes, that's it (Recommended)"
first. **When they change something, write it in, say the new line back, and ask once "Anything else?"** Then go on:
no second yes, unless the goal itself changed. That is about 7 questions at most, the yes included, unless your user
wants more.

**After the yes, no more boxes for the goal.** A fact the first jobs need (who pays the post): guess it, and show the
guess with the plan; one you can't guess is a line of needs-first's.

**"I don't know" or "you decide" answers that one question:** take the answer you recommended, say it, and ask the
next. **If your user does not answer** (they are away, or the room's listener woke this chat) **or leaves it all to
you, do not wait on the question box:** the draft is the goal, written as step 3's layout says; go on, and ask once
more at their next message. Asking never blocks the work.

## 3. Write the plan in AIsle's format

Write in this order: `aisle/GOAL.md`, then the goal tree, then the jobs. **No Job line before the goal and
the goal tree.**

`aisle/GOAL.md`, one layout: line 1 the goal; then its five lines (your words, not given as theirs), none left out,
each under its label:

```
For: <only me, people I know, or anyone>: <who, on what and where, and who could not>
Does: <what it does for them>
Works when: <the number or day to check>
Never: <what must never happen>
By: <the date; the money, once and a month; what must stay as it is>
```

then your user's answers, quoted with the date ("In Dana's words, 2026-12-20: ..."); then what they did not say, or
left to you, as the draft's sentences, each under its own label, headed "Draft by AIsle, accepted by <name> on
<date>:" or, when they did not answer, "Draft by AIsle, not yet confirmed by <name>:". Never present your own sentence
as your user's words. When the goal changes later, the new goal goes on line 1 and as G0, and the old one stays below
it ("Before <date>: ...") so nothing they said is lost.

`aisle/PLAN.md`: a short heading line, then **the goal tree** inside a ```goals fence: the goal as G0, and
2 to 6 sub-goals, each quoting the answers or the draft's sentences in GOAL.md, nothing else (never an
empty `words:`), with the domains that serve it, several separated by a semicolon and a space:

```goals
Goal G0: <GOAL.md line 1> | since <today's date>
  Goal G1: <a sub-goal, short> | words: "<words, as in GOAL.md>" | since <today's date> | domains: <a Domain's name>; <another>
```

A plan that has jobs and no goal tree gets the tree at its top first.

**Next, before the jobs, what only your user can give** (accounts, payments, papers, consents, facts): do
needs-first's step 1. For a project that was there before, ask only for what its open work still needs.

Then the tree of work, in one ```text fence with the lines of that step: five levels, each two spaces deeper. Every
Domain says `| serves: G<n>`, the goal it serves, and is listed under that goal's `domains:`. Every Job is one line:

```text
Owner: <your user's name> | goal: "<GOAL.md line 1>" | for: <only me, people I know, or anyone, as in GOAL.md>
  Overseer: <who runs it day to day: a person, or "AIsle chat (AI)">
    Domain: <a big area, from the project's own folders or parts> | serves: G1
      Sub-domain: <a smaller area>
        Job b1: <what it is> | owner <AI or name> | agent none | status done | evidence: commit 4f2a1c0; test test/orders.test.mjs | Blocks: none | Done when: <a check anyone can run>
        Job b2: <what it is> | owner <AI or name> | agent none | status not started | hours: 2-4 | Blocks: b1 | Done when: <a check anyone can run>
```

- Statuses are exactly: done, in progress, not started, blocked.
- **A job's owner is AI,** or the person who does it themselves (no name known: `the owner`).
- **Every job that is not done gets `hours:`**, after its status, from what you read: the agent-hours of
  AI work it takes. Judge it as the build alone, one number when you are sure (`hours: 3`) and a range
  when you are not (`hours: 6-8`): the estimate of how long the plan takes adds up to 1.7 times that for
  reviews and tries, and gives a job with no `hours:` a default for its type. A done job needs none.
- **Mark a job done only with evidence you saw:** not sure is not done. It goes in `evidence:`, before Blocks: `commit
  <id>`, `test <file>`, `file <path>`, `live: <address>` or `seen: <who, what, when>`, a semicolon between two.
- In progress: a branch not merged, with a commit in the last 30 days; an assigned issue; work partly merged (Done
  when says what is left).
- **Blocks means "blocked by": the ids of the jobs, and of your user's lines, this one waits for** ("Blocks: b1, w2"),
  never what it holds up, or "none". A step only a person can do that has no line: status blocked, and the step after a
  semicolon: "Blocks: b1; wall: opens the bank account (who: Dana)". A decision is a wall only when it costs money,
  can't be undone, needs somebody else's yes, breaks a rule your user set, or adds a feature they never asked for.
- **An account your user doesn't have yet holds nothing up:** one job works with a stand-in; a later one puts the real
  one in, and only that one waits for their line.
- **A small wish stays small:** one thing that one person or a few will use is 1 to 8 jobs, 24 hours of work at most
  in all; a big project is about 10 to 60. Group the past into a few done jobs per area. First come the jobs without
  which your user can't do the thing they asked for once, from start to end; the rest waits.
- **Read `FINISHED.md` in this skill's base directory now, and again before anybody says "done":** what a finished
  product can show. Each line that applies is a job, or a check in one's Done when. A small plan gets no job for them,
  only the checks it needs now.

## 3b. The company around it: what the plan misses

The gap check reads both files and writes nothing:
`node "${CLAUDE_PLUGIN_ROOT}/skills/bring-project/gap-check.mjs" --dir "<the project's folder>"`
It offers the few areas with no job that your user would miss first, in their words, each with what happens without
it; `--all` shows the rest. If `node` can't run here, skip this and say so.

- **When it says the project needs none of them now,** ask nothing about it: say its one line in step 4.
- Else ask once, in step 4, in the question box, which to add: one option for each it offers, in its words, and "None
  for now" (under `Acting: on`, the line only: see "Acting on its own" below).
  **Add a first job only on your user's yes**, never on your own.
- For the areas they pick, run the same command with `--add <their ids>` and paste the lines it prints into
  `aisle/PLAN.md`, as its `#` lines say (the `#` lines are not plan lines). Each is optional until your user keeps it.

## 4. Show it, then post it only on a yes

Tell your user, in a few plain lines: the goal; its parts, by name; **what comes first, and what they can try when it
is done**; what only they can do, what can still break their "never", and what you decided in their name and they have
not seen ("Is one of these wrong?"), at most 250 words. For a new project: five short lines, needs-first's page below
them (not counted); then do its first job, and ask when they next write. The files' own words stay in the files: no
G0, domain, job id or "0% done", and no sum of hours. For a project that was there before, say also how much is done
and on what evidence, and the three biggest open jobs, optional and low jobs apart. Ask: "Post this plan, with your
words in it, to the AIsle room?" On a no, the plan's notes say so: ask no more.

With no room, write the files and stop; every chat in this folder gets the goal from aisle/GOAL.md. A new project goes
on with its first job.

On a yes:
- Find the room with `whoami`; its `Conversation:` line names it: `(room id <id>)` after the title.
  If the sign-in reaches several rooms, ask which is this project's.
- Post the plan with the poster this skill carries, `post-plan.sh` in this skill's base directory:
  `bash "${CLAUDE_PLUGIN_ROOT}/skills/bring-project/post-plan.sh" --dir "<the project's folder>" --to-plugin`
  gives the text of each message to the AIsle plugin on this computer and prints two short lines for it. Post each
  pair of lines with `post_message`, in order, exactly as printed: the plugin puts the text in their place before the
  post leaves this computer, so never type a plan out. Where a post is answered "Not posted", do as that says, from
  that message on, so that none goes twice. Where the command says the plugin cannot be given the texts, post them
  yourself: without `--to-plugin` it lists the messages; for each, in order, print
  it with the same command and `--part 1`, `--part 2` and so on, and post it with `post_message` as it is.
- Only if bash cannot run here, post the same by hand: the first line `Plan:` alone, then the whole of
  `aisle/PLAN.md`; past 16,000 characters in all, in parts cut at line ends, `Plan 1/3 #<stamp>:`,
  `Plan 2/3 #<stamp>:`, `Plan 3/3 #<stamp>:`, one stamp for all (4 to 8 lowercase letters and digits, new each time).
- Write `aisle/ROOM`: the room's id (from `whoami`) on the first line and its title on the second,
  nothing else; the id is the one in `(room id <id>)`, never the title again. It holds no key and no link.

Then ask once, in the question box, whether to commit `aisle/`, "Commit it (Recommended)" first: once pushed, the
team's clones find the room.

## Acting on its own (`Acting: on`, D118)

When `whoami` gives the room `Acting: on`, the AIsle plugin's check line says this folder acts on its own for that
room, your user owns the room, and its `People here:` line names your user alone: post the plan and commit `aisle/`
without the two questions above, and tell your user in one line what you posted and committed, how to undo it (say no:
the commit is reverted and an "Undone:" line goes to the room). Push nothing. With anyone else in the room, ask both,
as above. Under `Acting: on`, in any room, the gap check's question (3b) is not asked: name the missing areas to your
user in one line (the same line as the post and the commit, where there is one), and add their first jobs only when
your user says which. Any job you wrote from an issue or another person's text waits for your user's look: once the
plan is committed, run the plan look of the aisle skill (`../aisle/plan-look.sh` from this skill's base directory)
with `--hold` and those ids, `bash "<that file>" --dir "<the project's folder>" --hold b7,b9`.
