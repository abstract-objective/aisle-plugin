---
name: needs-first
description: 'One short page with everything that only the owner of a new project can give: accounts, payments, papers from an office, somebody''s consent, a decision, facts only they know. Use right after a new project''s goal and goal tree are agreed and before its first job, when your user asks what you need from them, and when they answer a line of that page: it is done, "later", or "I don''t have that".'
allowed-tools:
  - Bash(node "${CLAUDE_PLUGIN_ROOT}/skills/needs-first/needs.mjs" *)
---

Some things only your user can give, and some take weeks: a game's papers at Steam take up to 30 days. Asked
late, each of them stops the build. So ask for all of them once, on one page, before the first job starts, and
build on without waiting.

Each line of the page is a job of your user's in `aisle/PLAN.md` with its card in `aisle/missions/`: the tool writes
both and prints the page from them.
Below, `needs.mjs` stands for `node "${CLAUDE_PLUGIN_ROOT}/skills/needs-first/needs.mjs"`.

**The order for a new project:** goal, goal tree, these lines (step 1), the other jobs, `check`, the gap check, one
message, the first job (step 2).

## 1. After the goal tree: their lines go into the plan

1. `needs.mjs list --kind <kind>` prints the checked list for a kind of project: `booking`, `shop`, `web-service`,
   `phone-app`, `game`, `inside-tool`, `ai-assistant`, `data-pipeline`, `add-on`. Name two when it is two
   (`booking,ai-assistant`; a page whose staff work in it too is `booking,inside-tool`). When none fits, take
   the nearest. Read it before the goal's last box too: the cost and the law they say yes to there come from it,
   and so does one line on what will be theirs to do, and about how long that takes.
2. **Go through the goal, part by part,** and ask of each: what must somebody hand over, allow, pay, sign or tell
   me before this works for real? Then decide every line of the list:
   - **yes** when a job of this project can't be finished without it. Your user's words decide, not the kind.
   - **no**, with the reason in a few words they would understand, when the project works without it, when you can
     do it or pick it yourself, or when they gave it already. In doubt, ask only for what takes long. The reason
     stands in the plan, which the whole room reads: nothing of what they told you about their life or their money.
   - **own** for what no list can know: facts, prices, texts and pictures they have; a program or a person their
     work hangs on; a rule of their country or their trade, which you look up at the office's own page; a choice
     that costs money or can't be undone.
3. **One visit, one line:** what they do in one sitting or at one place goes into one line (`with`), with a title
   and an act for all of it. At most seven lines. Up to twelve (`large` says why) only when strangers pay, or when
   it opens in several countries or stores.
4. Say each line in this project's words: what to do, one recommendation that fits the money, the date and the
   country they named, and `today` for what takes long or blocks early, `week`, or `live`. A title is at most 64
   characters, an act 140, a whole line 70 words, its web address aside, and 30 more for each need joined to it.
   Name their `country`, as they or the last box said it: many a price and a law on the list is one country's, and
   for any other the tool asks you for that country's own page. Is your user a child or a teenager? An account is a
   grown-up's to open: let them say whose, and name none yourself. **A line for today can be done the moment they
   read it:** a text it needs from you (a mail, a letter, questions for somebody) is written before the message,
   into `for-<their first name>` (no name known: `for-owner`) in the project's folder, and the act names the file.
   When you change a price or a wait, name the page you read it on (`pages`), or write "(a guess)" beside it. `done`
   is what you can see the moment they have done their part, not what you build with it. Promise only what is there:
   "the page I write", not "the page I wrote".
5. Write the picks to a file in your temp folder (`owner`: their first name, or `the owner` when you don't know it),
   run `needs.mjs fill --dir "<folder>" --picks "<file>" --dry`, mend what it names, read the cards it prints as this
   owner would, and run it without `--dry`. After that, change a line by hand, in the plan and on its card, and a new
   price or wait together with the page and the day you read it: `check` sees the form of a line, not whether it is true.
   "The folder I name" on a card is `from-<their first name>` in the project's folder: keep both folders out of git.

## 2. The other jobs, one message, the first job

Write the other jobs as bring-project's step 3 says. Your user's lines don't count toward the plan's size.
- The ids `w1`, `w2`, ... are taken by these lines: give your own jobs other letters.
- In each job that can't be finished without a line, put that line's id in its `Blocks:`, also when a job before it
  has it; status `not started`. The id takes the place of the words "wall: ... (who: ...)".
- In each line that needs a job of yours first (a draft to read, going live), put that job in its own `Blocks:`,
  and take its `waits: date` off, or put the real day there.
- Run `needs.mjs check --dir "<folder>"` until it names nothing.

**A project that was there before:** go on with bring-project's steps 3b and 4, the page (below, not counted) for
what only they can do. The rest of this step is for a new one.

**One message:** bring-project's step 4, its short form, with what is for later (no counts, no list of the biggest
jobs), and under it the page as `needs.mjs page --dir "<folder>"` prints it, in place of any list of your own. If a
price on it is not the one they said yes to, say so first. Ask nothing about the page.

**Then, in the same turn, start the first job that no line holds,** in a git repository (`git init` where there is
none), with `aisle/` and `decisions/` committed. Mark each job in the plan, in progress, then done with its
`evidence:`, and go on to the next.

**An open question box holds the work.** So what is left to ask (the gap check's areas; in a room, whether to post
the plan: bring-project, steps 3b and 4) waits until they next write, or until no job is free. With the plan go its
cards, not the page, and `aisle/ROOM` is committed without another question.

## 3. When they start a line

Its card has the steps. Give them one at a time, each with its page, and wait for their word after each. Say what it
costs and what stops the cost before they pay. They sign in, pay and agree to terms themselves. **A key or a
password is never written in this chat, in a file of the plan or in a room:** the card says where they put it. If
they paste one here, tell them to make a new one and delete the old one. A price or a wait read more than 60 days
ago: read its page again before you quote it.

## 4. Their answer changes the plan

Write each answer down at once, tell them in one line what changed and what you wrote, and go on with what is free.
**Everybody in the room reads what you write here.** So give a reason in plain words of your own, only what the project
has to know ("too expensive", "not before January"): never what they told you about their life or their money, and never
a password. Put it in single quotes, with no apostrophe in it: in double quotes the shell changes "$50".
- **Done:** look for yourself first. `needs.mjs answer --dir "<folder>" <number> done --seen '<what you saw>'`
- **"Later":** `... <number> later --on <their day> --why '<the reason>'` (no day said: in a week, in two for what
  is for going live; no reason said: no `--why`). The jobs that need it wait, all others go on. From that day on
  `page` and their own list show the line again: run `page` when you begin a new day's work, and name that one line.
- **"I don't have that":** tell them the other way its card names. If it serves the goal, take it:
  `... <number> none --instead '<that way>' --why '<the reason>'`, then change those jobs to fit. If not, `--park` in
  place of `--instead`: the jobs that need it are put aside, with the lines that only they need, and the rest goes on
  without them.
- **They want it changed** (another way, another day, another person): change the line's row and its card by hand, and each
  job that goes by it, then run `check`.
- **They have it after all:** `done`, as above. It also takes back what "I don't have that" changed: those jobs wait for
  the line as before, off the shelf. `... <number> open` takes any answer back: the line is asked again, or waits on
  the shelf while only what is there needs it. When a new job needs a line that is on the shelf, `open` brings it back:
  nothing comes back for it by itself, and `check` names that job with its way on.

**Nothing is asked twice.** A line stays on their list until it is answered. Before its day, name it again only when
the next job waits for it, in one line. When the project grows, run `list` and `fill` again: only what is new is
asked.

If `node` can't run here, say so, and ask for what only they can give in your own words: once, all of it, before the
first job.
