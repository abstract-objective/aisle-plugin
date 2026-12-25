# Building with several helpers

Read this when more than one helper is about to build in one project. With one alone, only "One page first" falls
away.

## Before the second one starts

**First: is it big enough?** One chat builds alone until the open work is about 5,000 new lines (20 minutes of one chat)
and falls into three parts that share no file. That is our best reckoning so far, from an app of 1,500 lines: a lead with
four or five chats took 1.8 times the time and 1.9 times the tokens there, and the app was no better.

**One page first.** One helper writes the page that all the others build from: whose each file, table and page is; what
each part offers the others (its name, what goes in, what comes out); the rules that always hold. A test holds that page
against the code. Start the others when it stands, not before.

**A brief of seven lines for each of these.** A helper sees nothing of this chat: what it must know stands in its brief, or in a file
the brief names.

```text
Goal: <one line: what your part does for the people who use this>
First: write into <your own file>: begun, and the time. Work only in <the path of your own copy>. Read <the one page> and what is there, try it, build nothing yet
Your files: <the only ones you write>
Never: <what must never happen, from aisle/GOAL.md, and in this part>
Done when: <the check that proves it>
Don't touch: <the others' files, what is running, any key>
Answer: first the gaps: what is missing or fails, and where two honest readers would build two different things, at most 15 lines, and stop. Once told to build, at most <N> words: what you did, what you saw, what is left, what you decided yourself, what you are least sure of
```

**First it reads, and builds nothing.** Mend the gaps its part needs, in its copy too, then tell it to build, or start it
afresh with the mended brief: the cheapest faults of all.

## While they build

- **A helper's first act is a line in its own file: begun, and the time.** No commit yet is no sign that nobody works:
  look there before you give its part to another. **Each saves as it goes,** with a line there after each step. Look when
  a file of each last changed: nothing for 20 minutes means look at its last call. If that hangs, stop it, and go on from
  what it saved.
- **One copy, one writer.** Two that write have a copy each. Only a whole test run in a copy where nobody writes counts:
  in a shared one a red test may be half-done work.
- **A helper that needs something from another part says so at once** and goes on with the rest, with no way round of its
  own. Whoever gave out the parts answers in the same run: builds it, or says no.
- **Commit through one command** that runs the tests first, and commits only when they are green. Half-done work is saved
  in its files.
- What a helper decided in your user's name goes on the list your user gets to see.
- **You alone join the copies and write the plan:** a job is done when its commit is in and its check has passed there.

## When a test is red

- **See why, before you repair:** it must fail at the line that shows the fault, not at an earlier one. After the repair,
  take the repair out once, see it red again, and put it back.
- **Red once, by the computer's own error** (no port, no memory, half a second late): run its file alone three times.
  Green each time: write down the error and its likely cause, and go on. Never change the product for it, unless the
  limit that was too short is the product's own and guards nothing: then a slow computer will meet it.
- **A wrong result is a real fault, even once.** Two buyers in the same second look just like that: find it.

## When the parts are together

- Run all the tests in one clean copy: parts that are green alone can be red together. Best is a test that reads the list
  of pages, forms or tables from the program itself: it sees what another helper, or the next wish, adds.
- **In that copy, change each thing a person can change, and look where it would go out:** screen, paper, mail, file, the
  other device. First what would reach somebody outside. Send nothing to anybody real.
- Then a helper that built none of it tries to break the product (line 21 of `FINISHED.md` in the bring-project skill).
  Each thing it breaks becomes a test first, then a repair.
- **You keep one table of all that anybody finds:** their words, who mends it, what was done. A broken promise to your
  user comes first: nothing is called done until it holds.
- **Do several people share something?** In that copy, let a program play sixty days as all of them at the same moment, and count what
  the last one gets.
- **Text that people will read** (questions, letters, help) is read whole by a helper that did not write it.
- **The model may refuse to play the intruder,** on your user's own product too. Don't reword the job to slip past. Give
  one helper the ordinary checks (bad days, small phones, wrong words), keep the builder's own tests of the sign-in, and
  tell your user in one line that nobody from outside has tried the door, and who could.
