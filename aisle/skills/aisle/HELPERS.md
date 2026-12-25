# Building with several helpers

Read this when more than one helper is about to build in one project. With one alone, only "One page first" falls
away.

## Before the second one starts

**One page first.** One helper writes the page that all the others build from: whose each file, table and page is; what
each part offers the others (its name, what goes in, what comes out); the rules that always hold. A test holds that page
against the code. Start the others when it stands, not before.

**A brief of six lines for each.** A helper sees nothing of this chat: what it must know stands in its brief, or in a file
the brief names.

```text
Goal: <one line: what your part does for the people who use this>
Your files: <the only ones you write>
Never: <what must never happen, from aisle/GOAL.md, and in this part>
Done when: <the check that proves it>
Don't touch: <the others' files, what is running, any key>
Answer: at most <N> words: what you did, what you saw, what is left, what you decided yourself
```

## While they build

- **Each saves as it goes,** with one line of progress in a file of its own after each step. Look when a file of each
  last changed: nothing for 20 minutes means look at its last call. If that hangs, stop it, and go on from what it saved.
- **One copy, one writer.** Two that write have a copy each. Only a whole test run in a copy where nobody writes counts:
  in a shared one a red test may be somebody's half-done work, yours too.
- **A helper that needs something from another part says so at once** and goes on with the rest. It builds no way round of
  its own. Whoever gave out the parts answers in the same run: builds it, or says no.
- **Commit through one command** that runs the tests first, and commits only when they are green. Half-done work is saved
  in its files.
- What a helper decided in your user's name goes on the list your user gets to see.

## When a test is red

- **See why, before you repair:** it must fail at the line that shows the fault, not at an earlier one. After the repair,
  take the repair out once, see it red again, and put it back.
- **Red once, by the computer's own error** (no port, no memory, half a second late): run its file alone three times.
  Green each time: write down the error and its likely cause, and go on. Never change the product for it.
- **A wrong result is a real fault, even once.** Two buyers in the same second look just like that: find it.

## When the parts are together

- Run all the tests in one clean copy: parts that are green alone can be red together. Best is a test that reads the list
  of pages, forms or tables from the program itself: it sees by itself what another helper, or the next wish, adds.
- Then a helper that built none of it tries to break the product (line 21 of `FINISHED.md` in the bring-project skill).
  Each thing it breaks becomes a test first, then a repair.
- **The model may refuse to play the intruder,** on your user's own product too. Don't reword the job to slip past. Give
  one helper the ordinary checks (bad days, small phones, wrong words), keep the builder's own tests of the sign-in, and
  tell your user in one line that nobody from outside has tried the door, and who could.
