# Porting skydeck to macOS: a plan for an AI coding agent on a Mac

You are an AI coding agent (Claude Code) running on a Mac, in a clone of this repository, and your
human said "read `docs/plans/mac-port.md` and start working on it". This file is your whole brief.
Follow it literally; where it is silent, do the safe thing named in part 10 (stop that task, write
it into the status file, go on with what does not depend on it).

**First: a start, or a resume?** Before any other command, run `ls .mac-port-scratch/status.md
.git/refs/heads` and `grep -c refs/heads/mac- .git/packed-refs` (neither runs `git`; the second
counts the branches git has packed into one file, and an error that there is no such file means
none). If the status file is there, or a branch named `mac-…` is listed or counted (a `git branch
--list 'mac-*'` says the same once part 2.1 has shown that `git` is real), you are RESUMING after a
stop or a context loss: read parts 3 and 10, then the status file, and go on from where it says. Do
not go through part 2 again and ask no question again: the answers are in the status file. The probe
alone may be run again at any time (it changes nothing): do so whenever its answers are not in the
status file. A changed tree is then your own unfinished task (look at it, then finish or undo it),
not your human's work. A `mac-…` branch with no status file means that the file was lost: you are
resuming all the same. Make it again from what the branches and the pull requests show (part 7),
count the fact run of part 4.2 as done (never run it again), and ask your human only those questions
of 2.2 whose answers you cannot tell. Otherwise this is the first start: part 2.

Every file, function and constant this plan names was checked against the code of `main` at commit
d3bb967. Names and lines drift: find each by searching for its name (your search tool, or `grep -rn
"<name>" src bin web test docs`; `rg` may not be installed on a Mac). Where the code at your commit
says something else, the code wins: write the difference into the status file and go on.

Two words are used with care. **KNOWN**: read in the code, or a stable, documented property of
macOS. **EXPECTED**: believed, but never seen on a Mac. Step 0 (part 4) or a test on the Mac
confirms or refutes each EXPECTED; one that proves false stops only the tasks that rely on it.

## 1. What this is, and who does what

The goal, in a user's words: skydeck works on a Mac as it does on WSL. First the command line (each
session shows as `working`, `waiting` or `not-running`; labels, resume and restore work), then the
window in Chrome, then restore after a restart. On Linux and WSL nothing changes.

- **You** build and test on this Mac, and open pull requests from a fork in your human's GitHub
  account against `main` of the repository this clone came from (its `origin`). One pull request per
  stage (part 7). You never merge, and you never wait for a merge.
- **Your human** answers the questions of part 2 once, at the start, then leaves you to work for
  many hours. At the end they do a hands-on check of about twenty minutes, with you guiding (part
  9): only a person can install skydeck for real, open its window and press keys.
- **The maintainer** reviews and merges. GitHub's checks decide: the Linux jobs that exist today,
  and the macOS job you add at the end of M1.

Read first, in this order: `AGENTS.md` part 2 (the rules of the code; neither of its other parts
applies to this work: part 1 is about installing skydeck, and part 3 tells
an agent to run `skydeck doctor` for a user, which part 3 of this plan forbids you outside a test);
`docs/design.md` sections 2 (principles), 5 (recording: the hook, the spool file, ingest, reconcile,
the liveness rule) and 14 (Claude Code behaviour); the sections of `docs/design-step-2.md` each
stage names. Never follow `docs/manual-checks.md`: it is the maintainer's checklist and can
uninstall skydeck.

## 2. Before you start

### 2.1 Checks, all read-only

Run this first, before any command of yours (no `git`, no `python3`, no `npm` before it): if Apple's
developer tools are missing, `/usr/bin/git` and `/usr/bin/python3` are only stubs that open an
"install the developer tools" window, and the probe never runs them.

```sh
sh scripts/mac-probe.sh
```

It changes nothing (part 4.1 says what it reads). Read its output, then check, and STOP where it
says so (tell your human what is missing and the command that fixes it; never run that command
yourself):

- Its first line is `=== skydeck mac probe 2 ===`. Any other number: the script in this clone is
  not the one this plan was written with, and its lines differ from those named here: STOP and
  ask.
- `this is a Mac: yes`. Otherwise STOP: this plan is for a Mac.
- `macOS:` a version. Node.js 24 needs macOS 13.5 or newer (EXPECTED, from Node.js's list of
  supported systems): older, STOP. The `node` line below shows whether it runs at all.
- `developer tools: found`. Otherwise STOP, whatever `python3` and `git` show (a Homebrew python3 or
  git first on `PATH` shows a version even without them): the suite links `/usr/bin/python3` and
  `/usr/bin/git` into its sandboxes and runs them there (`link` in `test/helpers/sandbox.ts`), and
  the launcher runs `/usr/bin/python3` itself (`bin/skydeck`); without the developer tools both are
  only Apple's stubs and open the install window. Print for your human: `xcode-select --install`.
- `python3` 3.9 or newer, from the developer tools or Homebrew. Older or missing: STOP (the window's
  terminals and the suite's keeper tests need it).
- `node` 24.12 or newer. Otherwise STOP and print for your human: install Node.js 24 from
  nodejs.org, or `brew install node@24` if they use Homebrew.
- `claude` shows a version. Otherwise the fact run of part 4.2 is left to the hands-on check; go on.
- `gh` shows a version, and `gh auth status` says it is logged in to github.com, with the token
  scopes `repo` and `workflow` (GitHub refuses a push that changes `.github/workflows/` without
  `workflow`, and M1's last task does). Otherwise STOP and print `gh auth login`, or `gh auth
  refresh -s workflow`, for your human.
- The repository and the fork. `<owner>/<name>` is `origin`'s (`git remote get-url origin`; `git` is
  safe to run once the probe has shown it is real). `gh api repos/<owner>/<name> --jq .fork` must
  print `false`: if it prints `true`, this clone came from a fork, and pull requests against it
  would never reach the maintainer: STOP and ask. `gh api repos/<owner>/<name> --jq .allow_forking`
  must print `true`, and `gh api user --jq .login` prints the login. Whether that account already
  has a fork: `gh api repos/<login>/<name> --jq '.fork, .parent.full_name'` prints `true` and
  `<owner>/<name>` for one (an error means no repository of that name; a repository of that name
  that prints anything else is in the way: STOP and ask); if it has one, its branches: `gh api
  --paginate repos/<login>/<name>/branches --jq '.[].name'`; a `mac-…` branch there is from an
  earlier try, which a push would collide with and force is forbidden: STOP and ask. Some company
  accounts may not fork outside their company: if `gh repo fork` refuses later, STOP and tell your
  human.
- A Chromium-family browser is found (`Google Chrome: in /Applications` is the default this port
  uses). Without one, M1 and M2a go on; tell your human that M2b's hands-on check needs Chrome.
- Its other lines stop nothing here. They are the facts of part 4.3: `/usr/bin/env -0`, the
  account's login shell, the terminal's variables and the uptime lines among them.

Then run `git remote -v` and `git status`: `origin` must be the repository on github.com and the
tree clean (at a first start a changed tree is your human's work in progress: STOP and ask), and
`git fetch origin` then `git show origin/main:scripts/mac-probe.sh` must work (this plan is on
`main`; without it your branches would start from a `main` without the plan: STOP and ask). Your
human is still there for these first commands, and for the questions that follow.

### 2.2 The questions, asked once

Ask your human all of these in ONE message, and wait for the answers. Then work without asking again
until part 9 or part 10 tells you to.

1. **The fork.** "May I fork this repository into your GitHub account `<login>` (`gh repo fork`), or
   use the fork you already have there, push branches to it and open pull requests from it against
   the original? Everything I push is public text: I will write no name, user name, machine name,
   path or employer into it. My commits carry an author name and e-mail, which become public too:
   may I set them for this clone only to your login and your GitHub no-reply address (`git config
   user.name "<login>"`, `git config user.email "<id>+<login>@users.noreply.github.com"`), or do you
   want your own?" (Take `<login>` and `<id>` from `gh api user --jq '.login, .id'`. Set them before
   the first commit; never commit without both set, or git makes up an address from the user and
   machine names.)
2. **Checks on the fork.** "Right after your answers I make the fork; then please switch GitHub
   Actions on for it (on the fork's page: Actions, then the button that enables its workflows),
   while you are still here. I start the checks there myself, on each branch, and read them before I
   open a pull request against the original."
3. **Many hours, and permissions.** "May I work unattended for up to 20 hours? Please keep the Mac
   plugged in with the lid open, and run `caffeinate -i` in a terminal tab of your own (Ctrl+C ends
   it), so that it does not sleep. I edit files only inside this clone. The commands the work needs
   are these families: `sh` (the probe, the fact run's script); `git` (status, diff, log, show,
   grep, rev-parse, merge-base, branch, remote, `config user.*`, fetch, add, commit, restore,
   switch, merge, push to your fork, and one `git clone` for the check at the end); `gh` (auth
   status, api, repo fork, repo view, pr create, pr view, pr checks, pr comment, workflow run, run
   list, run view, run watch); `npm` (ci, test, run), `npx playwright install chromium` (it
   downloads about 150 MB into `~/Library/Caches/ms-playwright`), `node`; `python3`; `perl` (to
   bound a command's time); `ps`, `sysctl`, `sw_vers`, `vm_stat`, `lsof`, `uname`, `xcode-select
   -p`; `mkdir`, `cp`, and `rm` only inside this clone and the suite's sandboxes; `kill` only for
   process ids the suite left behind; `grep`, `sed`, `awk`, `sort`, `head`, `tail`, `wc`, `find`,
   `tr`, `cat`, `dirname`, `ls`, `sleep`, `date`, `env`, `whoami`, `hostname`, `scutil --get
   ComputerName`; `shellcheck` if you have it; `claude --help`, and the one `claude -p` of question
   4. Many come in these forms: with `TMPDIR=/tmp` or `NODE_OPTIONS=…` in front, behind `perl -e
   'alarm …; exec @ARGV or exit 127'`, or as a block that starts with `facts="$(git …)"` (part 4.2):
   a permission rule for a family may not cover such a form. How you let them run without a question
   each time is your choice; I never change my own permissions or settings. If the session stops for
   any reason (a usage limit, a closed lid, a restart), start Claude Code again in this clone and
   say 'read docs/plans/mac-port.md and go on': I resume from my status file."
4. **The facts only your Claude Code can show** (part 4.2). Show them the `claude -p …` line of part
   4.2 as it is, and say: "May I run this once? It starts Claude Code scripted, in a throwaway
   folder inside this clone, with a throwaway hook that writes a file holding only these kinds of
   lines: NAMES (of environment variables and of the input's fields), YES/NO answers, WORDS FROM
   FIXED LISTS (anything else is written as "(other)") and one fully masked start time; never a
   value of yours, never free text. It costs a few cents at most (it stops at five) and takes at
   most two minutes. It runs with your own login and settings, so your own hooks, and any an
   administrator set, run as in any session of yours, and your own `CLAUDE.md` and this clone's are
   read as in any session started here. In your own folders it may leave what Claude Code leaves
   after any session: its own entry for this clone's folder in `~/.claude.json` (I never open that
   file), a transcript if one appears in spite of the flag that asks for none, and, if the time
   limit ends it, a stale live-session file in `~/.claude/sessions`. I look whether the last two are
   there, report them to you, and never read or delete them. If Claude Code refuses to run inside my
   session, that is the answer: I do not try another way. I run it once, never again if it fails."
5. **The end.** "At the end, will you do a hands-on check of about twenty minutes with me: install
   skydeck for real from a second clone I prepare at `~/skydeck-mac-check` (not from this one, where
   I work), open its window, press some keys, and once restart the Mac? Without it the window's look
   and keys stay unchecked."

A no to 1 or 3: STOP (you cannot deliver). A no to 2: open the pull requests without the fork's run
and say so in each. A no to 4: leave the hook facts to the hands-on check (part 9). A no to 5: say
in the final report what stayed unchecked. Then, while your human is still there: fork (`gh repo
fork --remote --remote-name fork`, part 7), make the branch `mac-m1`, write the answers into the
status file (part 7; it is never committed), and push the branch to the fork. The branch holds no
commit of yours yet: the push only shows whether pushing works (a push that asks for a login fails
now, not hours later when nobody is there). Ask your human to switch Actions on for the fork, and
take the base of part 8 for the first time (part 8, "The base"). Write the probe's answers into the
status file now, as forms and yes/no (part 3): they are needed from M1 task 3 on, and "Facts found
on a Mac" gets them only with M1's first commit. Only then the fact run of part 4.2.

## 3. Hard rules

On your human's machine (it holds their real Claude Code sessions and their work):

- Work only inside this clone (switch branches in it; no worktree) and the suite's sandboxes
  (`test/helpers/`). Every scratch file of yours that is not to be committed (the fact run's folder
  of part 4.2, a pull request's body, notes) goes into ONE folder at the clone's root,
  `.mac-port-scratch/`, which the repository's `.gitignore` names; you remove what you no longer
  need. Nothing goes under `.git/` (Claude Code treats it as a protected path: a write there asks
  for a yes, or is refused, whatever your human allowed, so it would stop you while you are alone),
  nor under the home folder or `/tmp`. The one exception is the check clone of part 9,
  `~/skydeck-mac-check`, made once at the end. The status file lives in that folder too, as
  `.mac-port-scratch/status.md` (part 7): it is never committed, so it is in no pull request and
  never reaches `main`, and it stays where it is when you switch branches. It is the one file there
  you never remove; never run `git clean`, which would delete it. (The caches `npm` and Playwright
  keep, and `gh`'s own settings, are theirs to write.) Reason: everything else is your human's.
- Run code only through the suite (`npm test`, `npm run test:page`, the commands of part 8, and test
  files you name), the probe and the fact run of part 4. Some test files alone are always run as
  `node --test --test-global-setup=test/helpers/clock-watch.ts <file> [<file> …]`, or with one
  quoted glob in place of the files (`"test/window/**/*.test.ts"`), as the scripts of `package.json`
  do it. Never `node --test` with no file: node then runs every file under `test/`, the helpers and
  fixtures too, as programs of their own outside any sandbox (one of them once opened a real
  installation's database that way). Never with a folder in place of files, and never with a helper
  or a fixture named as a test file. Never run `bin/skydeck` or `node src/...` outside a test, not
  even with `--help`: the launcher writes a cache into `~/.cache/skydeck`, most commands read the
  real `~/.claude`, and `install`, `window`, `update` and `uninstall` change the real installation.
  Reason: a test's sandbox has its own home; your human's does not.
- Never edit Claude Code's settings files (`~/.claude/settings*.json`, `.claude/settings*.json` of a
  project) or `~/.claude.json`, and never read a transcript (`~/.claude/projects/`). Never change
  your own permissions or settings. Reason: they hold your human's settings and conversations, and
  their choices.
- Never start, stop or signal a Claude Code session, except the one scripted run of part 4.2. Never
  `kill`, `pkill` or `killall` by name or pattern; signal only process ids you started yourself.
  Reason: your human's sessions run under the same user.
- Never start a program with a window: not Chrome, not `open`, not `skydeck window`. The page tests
  use Playwright's headless Chromium, which is fine. Reason: an unattended window or browser tab on
  your human's screen is a surprise, and can act on their real profile.
- No `sudo`, no global install (`npm install -g`, `brew install`, `pip install`), no remote script
  piped into a shell: print such a command for your human. Reason: those change the machine.
- Never push to `main`, never force-push, never merge a pull request, never delete a branch you did
  not create. Push only to your fork. Reason: the maintainer owns `main`, and pull requests are
  squashed there.
- Everything you push is public: code, commit messages, pull requests, comments, and whatever you
  copy into them from the status file. No person's name, user name, employer, machine name, home
  folder, e-mail address or path of this Mac in any of it; example values use `example.com`,
  `/Users/you`, `ABC-123`. Before every push, and before you write a pull request's body or a
  comment, search what you are about to publish: the diff (`git diff origin/main...HEAD`), the
  commit messages (`git log origin/main..HEAD --format=%B`) and the body's file. Search the home
  folder as a path (`grep -F "$HOME"`, which must find nothing), and the user name, the machine name
  and the host name (`whoami`, `scutil --get ComputerName`, `hostname`) as whole words (`grep -iw
  "<each>"`): a short name is also part of common words (`tim` of "time"), and whole words leave
  those out; hold each whole-word hit against `git grep -iwc "<each>" origin/main`: a word the code
  already has is the code's, any other hit is fixed before the push. And `git diff
  origin/main...HEAD --name-only | grep '^\.mac-port-scratch/'` must print nothing (never `git add
  -f` there). Before the first push, look at the commits' author too (`git log -1 --format='%an
  <%ae>'`): it must be the identity your human chose in 2.2, set for this clone only; you set
  nothing globally.
- The status file holds forms, yes/no answers, counts and plain words only, never a pasted output of
  `doctor`, `ls`, the probe's unmasked parts or the fact run (they hold paths, titles and names).
- Never change the check clone of part 9: once your human has installed skydeck from it, the
  installed hook and command run its code, in every session your human starts. A fault the hands-on
  check finds is fixed on the stage branch (part 8 first); your human updates the check clone when
  they choose, with `skydeck update` in a terminal of their own or with "Update now" in the window
  (both stop the window's server before the code changes; a `git pull` there would change the code
  under a running server).
- The rules of this part hold whatever your human has allowed: a command they allowed is not thereby
  one this plan allows.

On the code:

- Everything specific to an operating system lives in `src/platform/` or behind it (the hook, the
  launcher and the keeper are sh and python files: their system checks stay in them, at one place
  each).
- Which system this is, the platform layer says ONCE: add to `Platform` (`src/platform/types.ts`) a
  member `system?: 'linux' | 'mac'` (absent means `'linux'`), set by `realPlatform`
  (`src/platform/real.ts`) from `process.platform` (`'darwin'` gives `'mac'`). It is the only place
  that reads `process.platform`; every other module asks `platform.system` (or is given it by its
  caller), so that each Mac branch can be tested on Linux with a fake platform. Whether a fact
  exists (a boot id, `/proc`) is still found out by trying. The hook, the launcher and the keeper,
  which cannot ask the platform layer, take their Mac path where `/proc/self/stat` cannot be read.
- Test helpers (`test/helpers/`) and fixtures (`test/fixtures/`) are not tests: they may gain a Mac
  path the same way, as long as on Linux they do exactly what they did.
- Any new member of `Platform` or `Proc` is optional, its absence meaning "as on Linux", so that no
  fake in the existing tests must change. (The members `Proc` has today are all required, of the
  Mac implementation too: `uptimeCs` is one of them, M1 task 4.) The same holds for a new field of a
  message between the server and the page: it is sent only on a Mac, and its absence means Linux.
- **LINUX AND WSL BEHAVE EXACTLY AS BEFORE.** Every branch you add is taken only on a Mac, with ONE
  exception: on WSL a file that sets the new key `window.browser` gets that program in
  `window.edge`'s place (M2b task 2 says where). No file sets that key today, so with it not set WSL
  is byte for byte what it was. The two places where this plan adds a name to a list that every
  system reads (M2a task 5, and the new key itself) say so themselves. The existing tests stay green
  and untouched, with four exceptions: a case (or a `describe` group) may be skipped on a Mac with
  its reason named; a file that cannot even load on a Mac may get one guard at its top that skips
  the whole file on a Mac with its reason (part 5, M1 task 1); a test whose expected text says that
  macOS is not supported changes with that text; and a test that lists every key of `config.json`,
  or builds a whole configuration, gains the new key of M2b task 2: one line at each place where it
  holds the window's keys, and nothing else (M2b task 2 names them).
- No runtime dependency (Node.js's own modules only); Node.js 24.12 or newer; python3 3.9 or newer
  (the developer tools' python3 is 3.9 today). No new dependency of any kind.
- On a Mac without Apple's developer tools, `/usr/bin/git` and `/usr/bin/python3` are stubs that
  open a window. No code of skydeck may start one of them there: not a command, not the window's
  server, not its check for a newer skydeck (M1 task 7 builds the one guard; decision 6.9). One
  start is left until M2a task 3 takes it away: the launcher's, for the window's server.
- The words a user reads are plain, and true on the system they read them on.
- Prose lines in the documents and comment lines in the code are at most 100 columns wide, as code
  lines are (prettier does not wrap the documents for you: `docs/` is in `.prettierignore`).
- Every shell file you change or add passes `shellcheck`: the lint job of `.github/workflows/ci.yml`
  runs it on the files its `shellcheck` line names (add a new shell file there), and where
  `shellcheck` is on PATH you run it yourself before each push.
- A change in behaviour updates the design (`docs/design.md`, `docs/design-step-2.md`: `AGENTS.md`
  part 2) and the guide (`docs/install.md`: this plan's rule) in the same pull request. So do
  `README.md`, `docs/quick-start.md` and `AGENTS.md` part 1, in the stage that makes a sentence of
  theirs untrue: each stage's document task names what it must look at.
- A stage that changes what a user can see adds ONE note in `docs/news/` to its pull request (all
  four stages do; the folder's `README.md` gives the format, and `test/news.test.ts` checks every
  file there): what a Mac user will see and how to use it, in plain words, with no file, function
  or stage name. The note is what decides the version: a pull request merged with a note becomes
  the next minor version, one without the next patch version (`AGENTS.md` part 2). Nobody writes a
  version or a tag: `package.json` stays `0.0.0`, and you never make a git tag, in the fork either.

## 4. Step 0: the facts only a Mac can tell

### 4.1 The probe

`sh scripts/mac-probe.sh` (you ran it in 2.1). It prints, masked so that the output can go into a
public pull request: macOS and program versions (never running Apple's stubs), which python3 facts
the keeper needs (`SO_PEERCRED`, `getpeereid`, `sysctlbyname`), BSD `date`'s answer to `+%s%N`, the
form of `kern.bootsessionuuid`, `ps -o lstart=` and whether it is stable, the cost of one `ps` call
and of a snapshot of all processes, whether the `CLAUDE*` variables Claude Code is known to set are
in your own environment (and how many others), and the field names and value forms of your own
Claude Code's live-session file (`<Claude Code's folder>/sessions/<pid>.json`), with the one answer
M1 hangs on: `procStart equals ps lstart` read in English and UTC (as skydeck will), in English and
local time, and in the language and zone of this Mac, each YES or NO. It finds your own file by
walking up the parents of its shell; when it says "no Claude Code among this script's parents", it
reads the newest three files instead (still masked): note that in the facts.

It also prints, each as yes or no, a word from a fixed list or a masked number: whether
`/usr/bin/env -0` prints an environment with a zero byte after each variable (doctor's fresh login
shell is asked that way: `commandText` in `src/cli/fresh-shell.ts`); the name of the account's
login shell as Node.js reads it (`os.userInfo().shell`, where skydeck's `loginShell` comes from);
which variables of a fixed list of a Mac terminal's own are set (`TERM_SESSION_ID here: yes`; the
names only); and, for a later change that this port does not make, whether a clock that never steps
back can be read by `perl` (as the hook could) and by Node.js, and whether the two readings agree.

How to read these lines:

- `/usr/bin/env -0` says `yes`, `no`, or `no env there` (which counts as no).
- The login shell is one of `zsh bash sh fish dash ksh tcsh`, or `other`, `none` (the account
  names no shell), `failed` or `no node`. skydeck's doctor starts only `zsh`, `bash` and `fish`.
- A `<NAME> here: yes` says that the name is set where the probe ran: in the environment your
  Claude Code got from the terminal it was started in. Where your Claude Code was started from the
  desktop app or from an editor, a yes there is not a terminal's: macOS gives
  `__CFBundleIdentifier` to whatever an application starts (EXPECTED), and the terminal's own
  names say `no`. Such answers decide nothing about terminals; say in the facts where it ran.
- The uptime lines are `perl CLOCK_MONOTONIC` and, for each of `node os.uptime()` and `node
  process.hrtime`, its masked form and whether it `is perl's CLOCK_MONOTONIC (within 2 s)`. Other
  answers (`not available`, `failed`, `no number in its answer`, `unknown`, `node's clocks: not
  read: no node`) are written down as they are. A `yes` says only that the two readings agreed
  when the probe ran: it does not say that the two are one clock. macOS documents
  `CLOCK_MONOTONIC` as counting on while the Mac sleeps, and `CLOCK_UPTIME_RAW` as the clock that
  stops then (KNOWN, from their manual page); a clock of Node.js that stops in sleep would still
  agree on a Mac that has not slept since it started.

Two facts it cannot ask without writing a file or starting a program it must not start; a test run
tells them, and M1 task 1 names where: whether Apple's `python3` and `git` work through a link in a
sandbox, and whether the page tests' Chromium writes under the real `~/Library`. A third, whether a
pty keeps what its program wrote right before it ended, is M2a task 1's.

### 4.2 What a hook receives: one bounded run of Claude Code

Only with a yes to question 4 of 2.2, and ONCE in the whole plan (never in a loop, never in the test
suite, never again if it fails). The suite runs the block below only with a stand-in `claude`
(`test/mac-port-plan.test.ts`): it checks the flags, which markers reach `claude`, and that every
line the hook writes has one of the forms below; keep it passing if you change the block. The probe
cannot see a hook's environment; one scripted run of Claude Code shows it. It runs with your human's
own login and settings, as any session of theirs does:

- `--settings <file>`: a throwaway settings file whose only content is a `SessionStart` and a
  `SessionEnd` hook, a script that writes into the run's folder only NAMES (of the environment
  variables and of the input's fields), YES/NO answers, WORDS FROM FIXED LISTS and one fully masked
  start time: never a value of your human's, never free text; whatever does not fit a fixed list is
  written as `(other)`. Hooks of all levels merge (EXPECTED: not documented), so your human's own
  hooks, and any set by an administrator, run too, as in any session of theirs.
- `--tools ""` and `--disallowedTools "mcp__*"`: no built-in tool and no MCP tool;
  `--strict-mcp-config` with an empty `--mcp-config`: no MCP server is started.
- `--no-session-persistence`: the session is not saved to disk (documented); whether a `-p` run
  writes anything else is not documented (EXPECTED: no more than the after-check below looks at).
  `--max-budget-usd 0.05`, `--model haiku`: one short answer from the cheapest model; a few cents at
  most, and it stops at five. Your human's own `CLAUDE.md` and the clone's are read as in any
  session started there. `--max-turns 1` is given where `claude --help` lists it, and left out where
  it does not (with no tools one answer is one turn).
- `env -u` of three of your own session's variables (`CLAUDE_PID`, `CLAUDE_CODE_SESSION_ID`,
  `CLAUDE_CODE_ENTRYPOINT`): a hook inherits Claude Code's environment, so without this the hook
  could show your session's values instead of what the scripted run sets. Nothing of the login, the
  provider or the settings is removed, and `CLAUDECODE` stays as it is.
- Claude Code has a guard against a session started inside a session; it looks at `CLAUDECODE`,
  which the run leaves as it is, so the guard sees the nesting. Whether it lets a `claude -p`
  through is not documented (EXPECTED: yes, it lets non-interactive commands through). If Claude
  Code refuses the run because it runs inside your session, that is the answer: no other form is
  tried, and the facts move to the hands-on check.
- At most two minutes (`perl -e 'alarm 120; exec @ARGV or exit 127'`; 127 means `claude` could not
  be started), in a folder of its own, `.mac-port-scratch/facts` at the clone's root (part 3).

Never use `--restricted`, `--bare`, `env -i` or another `CLAUDE_CONFIG_DIR` for it: your human's
login or provider settings would be lost. First check that `claude --help` lists each flag that
bounds the run: `-p`, `--settings`, `--tools`, `--disallowedTools`, `--strict-mcp-config`,
`--mcp-config`, `--no-session-persistence`, `--max-budget-usd` and `--model`. If one is missing,
STOP the fact run (not the port): the facts move to the hands-on check (part 9). (`--max-turns`
alone the block looks for itself.)

First write "fact run: started" into the status file (it is on disk at once: the file is never
committed); if the status file already says so, never run it again (this is how ONCE survives a
context loss). Then make the folder, the hook, the settings file and the run script, and run it (one
block, as it is):

```sh
facts="$(git rev-parse --show-toplevel)/.mac-port-scratch/facts"
mkdir -p "$(dirname "$facts")" || exit 1
mkdir "$facts" || { echo "$facts is there already: stop"; exit 1; }
cat >"$facts/hook.sh" <<'EOF'
#!/bin/sh
# Records what a hook receives: names, yes/no answers, words from fixed lists and one fully
# masked start time; never a value, never free text.
{
  echo "event: $1"
  echo "CLAUDE* variable names:"
  awk 'BEGIN { for (k in ENVIRON) if (k ~ /^CLAUDE/) print "  " k }' | sort
  perl -MJSON::PP -e '
    local $/; my $j = decode_json(<STDIN>);
    print "input field names:\n"; print "  $_\n" for sort keys %$j;
    my $s = $ENV{CLAUDE_CODE_SESSION_ID};
    print "CLAUDE_CODE_SESSION_ID equals session_id: ", (defined $s && $s eq ($j->{session_id} // "") ? "yes" : "no"), "\n";
    my %word = map { $_ => 1 } qw(cli sdk-cli sdk-ts sdk-py claude-vscode claude-desktop);
    my $e = $ENV{CLAUDE_CODE_ENTRYPOINT};
    print "CLAUDE_CODE_ENTRYPOINT: ", (!defined $e ? "(not set)" : $word{$e} ? $e : "(other)"), "\n";'
  case ":$PATH:" in *:/usr/sbin:*) echo "PATH holds /usr/sbin: yes" ;; *) echo "PATH holds /usr/sbin: no" ;; esac
  case ":$PATH:" in *:/bin:*) echo "PATH holds /bin: yes" ;; *) echo "PATH holds /bin: no" ;; esac
  pid=${CLAUDE_PID-}
  case $pid in
    '' | *[!0-9]*) echo "CLAUDE_PID is a number: no"; pid=0 ;;
    *) echo "CLAUDE_PID is a number: yes" ;;
  esac
  name=$(ps -o comm= -p "$pid" | sed 's#.*/##')
  case $name in claude | node) ;; *) name="(other)" ;; esac
  echo "command name of CLAUDE_PID: $name"
  parent=$(ps -o comm= -p "$PPID" | sed 's#.*/##; s/^-//')
  case $parent in sh | bash | zsh | dash) ;; *) parent="(other)" ;; esac
  echo "the hook's parent: $parent"
  echo "ps lstart of CLAUDE_PID, masked: [$(LC_ALL=C TZ=UTC ps -o lstart= -p "$pid" | sed 's/[A-Za-z]/a/g; s/[0-9]/9/g')]"
} >"$(dirname "$0")/$1.txt" 2>/dev/null
exit 0
EOF
printf '{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"sh %s/hook.sh SessionStart","timeout":5}]}],"SessionEnd":[{"hooks":[{"type":"command","command":"sh %s/hook.sh SessionEnd","timeout":5}]}]}}\n' \
  "$facts" "$facts" >"$facts/settings.json"
cat >"$facts/run.sh" <<'EOF'
#!/bin/sh
cd "$1" || exit 1
# --max-turns only where this claude lists it: with no tools one answer is one turn anyway.
set --
if claude --help 2>/dev/null | grep -q -e '--max-turns'; then set -- --max-turns 1; fi
env -u CLAUDE_PID -u CLAUDE_CODE_SESSION_ID -u CLAUDE_CODE_ENTRYPOINT \
  perl -e 'alarm 120; exec @ARGV or exit 127' \
  claude -p "Reply with the single word ok." --settings "$PWD/settings.json" \
  --tools "" --disallowedTools "mcp__*" --strict-mcp-config --mcp-config '{"mcpServers":{}}' \
  "$@" --max-budget-usd 0.05 --no-session-persistence --model haiku </dev/null >answer.txt 2>&1 &
echo "$!" >pid.txt
wait "$!"
echo "claude ended with $?"
EOF
sh "$facts/run.sh" "$facts"
```

Then read `.mac-port-scratch/facts/SessionStart.txt` and `SessionEnd.txt` (not `answer.txt`: it is
Claude Code's answer or its error, which may name the account; read only whether it is the word
`ok`, and whether it says that Claude Code may not run inside a session). Write the facts, as forms
and yes/no, into "Facts found on a Mac" below (in the M1 branch), and "fact run: done" with its
outcome into the status file. Then check what the run left in your human's own folders, by name
only:

- a transcript in spite of the flag: `ls -d
  "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/*mac-port-scratch*`;
- a stale live-session file, if the time limit ended the run: `ls
  "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/sessions/$(cat .mac-port-scratch/facts/pid.txt).json"`;
- Claude Code's own entry for the clone's folder in `~/.claude.json` may exist: never open that
  file; just say so.

Whatever is found is REPORTED to your human (in the status file and at the end), never read and
never deleted. Then remove the run's folder (`rm -r .mac-port-scratch/facts`, from the clone's top
folder).

If the run failed (`claude ended with` another number than 0, 127 when `claude` could not be
started), or `SessionStart.txt` is missing (the hooks did not fire), try nothing else: the facts
move to the hands-on check, where your human's real install shows them at its first session. Whether
`SessionEnd` runs at a normal end of a `-p` run is not documented (EXPECTED: yes); a missing
`SessionEnd.txt` alone is a fact to write down, not a failure.

What it settles: whether `CLAUDE_PID`, `CLAUDE_CODE_SESSION_ID` and `CLAUDE_CODE_ENTRYPOINT` are set
in a hook on a Mac (the hook relies on all three: `bin/skydeck-hook`; `CLAUDE_PID` is documented
from Claude Code 2.1.214, `CLAUDE_CODE_ENTRYPOINT` is not documented: EXPECTED), whether
`CLAUDE_PID` is the `claude` process, the input's field names, that the hook's parent is a shell,
and whether a hook's `PATH` holds `/usr/sbin` (where `sysctl` is) and `/bin`.

### 4.3 How each open question is settled

| Open question | Settled by |
|---|---|
| The form of `procStart` in Claude Code's live-session file on a Mac (EXPECTED: the text of `ps -o lstart=` under `LC_ALL=C TZ=UTC`, like `Thu Nov  5 09:12:33 2026`, two spaces before a one-digit day; else the same text in the Mac's local time) | the probe: `procStart (text): [...]` and its three `procStart equals ps lstart` lines (English and UTC; English and local time; the Mac's own language and zone); where the first two both say YES (a zone at UTC now), part 9 step 2 |
| `CLAUDE_PID`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_ENTRYPOINT` in a hook on a Mac; whether a hook's `PATH` holds `/usr/sbin` | the fact run (4.2); else the hands-on check |
| `kern.bootsessionuuid`: present, a UUID, its case (EXPECTED: upper case) | the probe |
| BSD `date +%s%N` (EXPECTED: no nanoseconds; prints a literal `N`) | the probe: `date +%s%N: [9999999999A]` means no |
| The cost of `ps` | the probe: `ps cost`, `ps snapshot cost` |
| python3's `SO_PEERCRED` (EXPECTED: missing), `getpeereid`, `sysctlbyname` | the probe |
| Whether `/usr/bin/env -0` prints the environment with a zero byte after each variable (EXPECTED: yes) | the probe: `/usr/bin/env -0: yes`; with a real login shell, part 9 step 4 |
| The account's login shell as Node.js reads it (EXPECTED: `zsh`, read from the account and not from `$SHELL`) | the probe: `the account's login shell, as node reads it` |
| Which variables a Mac terminal sets for its own tabs (`TERM_SESSION_ID`: KNOWN for Apple's Terminal; any other: EXPECTED) | the probe: its `<NAME> here: yes` lines, where it ran under a terminal (4.1); used by M2a task 5 |
| Whether the hook (through `perl`) and Node.js can each read a clock that never steps back, and whether the readings agree at that moment (not known; a yes does not prove one clock: 4.1) | the probe's uptime lines; only written down: nothing in this port builds on it (6.1) |
| Whether Apple's `python3` and `git` work through a link in a sandbox's `bin`, with a made-up `HOME` and a `PATH` of that one folder (EXPECTED: yes) | M1 task 1, its first two test files |
| Whether Playwright's Chromium writes under the real `~/Library` in spite of the sandbox's `HOME` (not known) | M1 task 1, after the first page run |
| Whether a pty keeps what its program wrote right before it ended (not known) | M2a task 1: `test/keeper/exit.test.ts` on the Mac |
| How many tests fail on a Mac, and why | M1 task 1 |
| Exact arguments of a running process (EXPECTED: through `sysctl` `KERN_PROCARGS2`) | M3 task 2, with a stand-in program (never with Claude Code) |
| Chrome's Cmd+click on a link (6.5), Ctrl+Tab, Cmd shortcuts in an app window; Option on your human's layout; notifications; the Dock icon and title | the hands-on check (part 9); misses go into the report |
| How the terminal's text looks in Chrome on a Mac: the font, Claude Code's symbols (`⏺ ⎿ ⏵`) in the program's colour, box lines that join (EXPECTED with the fonts of M2a task 6) | the hands-on check (part 9 step 3) |
| Whether a login zsh in a session's shell puts the system's folders first on `PATH` again (EXPECTED: yes, through `path_helper` in `/etc/zprofile`) | the hands-on check (part 9 step 4); a known limit for the guide |
| Whether `kern.bootsessionuuid` changes with a restart (EXPECTED: yes) and not with a logout | the hands-on check (restart); logout is a known limit (6.7) |
| Whether macOS asks for permissions when a session in the window works in `~/Documents` or `~/Desktop` | the hands-on check; report what appeared |

### Facts found on a Mac

Found on 2026-12-24, in Claude Code started from iTerm2. (Written in plain words, as forms and
yes/no only, with nothing between backticks: the plan's own test leaves this one section alone.)

- Versions: macOS 26.7.1 on Apple silicon, Darwin 25.6.0, Claude Code 2.1.358, node 26.3.0, python3
  3.15.1 from Homebrew first on PATH and 3.9.6 from the developer tools, git 2.50.1, perl 5.34.1.
- date with +%s%N prints nanoseconds, digits only (EXPECTED was: it does not). An older macOS may
  not, so the hook keeps the perl fallback.
- kern.bootsessionuuid: a UUID in upper case.
- ps lstart: the expected form, padded with spaces at the end, the same in two calls. For a pid
  above 99999 ps prints an error (process id too large) and exits 1: such a number is no process.
- ps costs about 50 ms a call and 81 ms for a snapshot of 662 processes on this Mac.
- python3: SO_PEERCRED no, LOCAL_PEERCRED yes, getpeereid yes, prctl no, sysctlbyname yes,
  RLIMIT_CORE yes.
- vm_stat: a first line with the page size, then one line per kind of page.
- /usr/bin/env -0: yes. The account's login shell, as node reads it: zsh.
- The terminal's variables that are set: TERM_SESSION_ID, ITERM_PROFILE, LC_TERMINAL,
  LC_TERMINAL_VERSION, COLORFGBG, __CFBundleIdentifier. Not set: LaunchInstanceID.
- Uptime: perl's CLOCK_MONOTONIC and node's os.uptime agree; node's process.hrtime does not.
- Apple's python3 and git work through a link in a sandbox: yes.
- The live-session file has the fields asksForConvertedSkills, cwd, entrypoint, kind,
  messagingSocketPath, name, nameSince, nameSource, peerFeatures, peerProtocol, pid, pidDomain,
  procStart, promptedAt, sessionId, startedAt, status, statusUpdatedAt, updatedAt, version. Its
  procStart is the text of ps lstart: in English and UTC YES, in local time NO, in the Mac's own
  language and zone NO. The form taken is 'utc', settled.
- The fact run ended with 0 and both hooks fired. In each, CLAUDE_PID is a number and the claude
  process, CLAUDE_CODE_SESSION_ID equals the input's session id, CLAUDE_CODE_ENTRYPOINT is sdk-cli,
  and PATH holds /usr/sbin and /bin. The hook's parent is no shell of the list (EXPECTED was: a
  shell); nothing reads it. Input fields: cwd, hook_event_name, session_id, source, transcript_path
  at the start; cwd, hook_event_name, prompt_id, reason, session_id, transcript_path at the end. It
  left no transcript and no live-session file.

## 5. The stages

In order: M1, M2a, M2b, M3. The window needs the command line's process facts (the server refuses to
start without its own process start and a boot id: `ownLine` in `src/window/server.ts`; a keeper
exits before it binds its socket without them: `main` in `bin/skydeck-keeper`).

Every task below is test first: write the tests it names, run them and see them fail on the Mac,
then write the code. A test of Mac behaviour that can also run on Linux runs there with stand-ins
(sh scripts written into the sandbox's `bin`, as `test/bin/hook.test.ts` writes a stand-in `date`);
a test that needs the real Mac (real `ps`, `sysctl`, a real keeper) is skipped elsewhere with the
reason "needs a Mac".

### M1: the command line on a Mac

Goal: after `skydeck install` on a Mac, `skydeck ls` shows each open session as `working` (a turn
runs) or `waiting` (at its prompt, or asking something), and the others as `not-running` (the states
of `docs/design.md` 6.2; `running` is only the fallback when no live-session file of the session can
be trusted); `show`, labels, groups, notes, `resume` and `restore` work, and `doctor` tells the
truth.

**Task 1: the suite tells the truth on a Mac.** On a Mac, run every test with `TMPDIR=/tmp` in
front: the sandbox's root is made under the system's temporary folder (`sandbox` in
`test/helpers/sandbox.ts`), and the default one on a Mac (`/var/folders/…`) makes a terminal's
socket path in it longer than a Mac allows (103 bytes; KNOWN).

First, two files alone:

```sh
TMPDIR=/tmp node --test --test-global-setup=test/helpers/clock-watch.ts --test-timeout=60000 \
  test/update/version-fetch.test.ts test/ticket-status-programs.test.ts
```

They start Apple's `git` and `python3` the way the whole suite does: through a symbolic link in a
sandbox's `bin` (`link` in `test/helpers/sandbox.ts`), with a made-up `HOME` and a `PATH` of that
one folder. Apple's two programs in `/usr/bin` are small launchers that look the developer folder
up themselves; that they work this way is EXPECTED. If these files fail and the failure names
`xcrun`, `xcode-select`, a developer folder or a program that was not found, every git test and
every keeper test would fail for that one reason: give `link` a Mac path (part 3 allows a helper
one) that links, for these two names, the real program in the developer folder (`<what
xcode-select -p prints>/usr/bin/<name>`, the probe's own rule), and run the two files again. A
failure for any other reason says nothing about this fact: take it then from the first git case and
the first keeper case that get as far as starting their program. Write the answer into "Facts found
on a Mac".

Then run the whole suite on the unchanged code, with a limit per case (many cases wait for a server
or a keeper that never starts on a Mac yet) and one quoted glob per run, never a folder (part 3):

```sh
TMPDIR=/tmp node --test --test-global-setup=test/helpers/clock-watch.ts --test-timeout=60000 \
  "test/<folder>/**/*.test.ts"
```

once for each folder of `test/` that holds test files (`find test -name '*.test.ts'` shows them),
once with `"test/*.test.ts"` for the files at its top, and, after `npx playwright install
chromium`, once with `"test-page/**/*.test.ts"`.

Right before that first page run, make a marker (`date > .mac-port-scratch/before-page-run`), and
write into the status file which of the five folders named below are there already (`ls -d` with
the same five names; a browser of your human's own may have made them). Right after the run, look
whether Chromium wrote under the real home in spite of the sandbox's `HOME` (on a Mac a program
can find its home through the account; not known for Playwright's Chromium). Look only at the
folders such a browser would use, by their names, and at the names directly inside the two folders
above them:

```sh
find "$HOME/Library/Application Support/Chromium" \
  "$HOME/Library/Application Support/Google/Chrome for Testing" \
  "$HOME/Library/Caches/Chromium" "$HOME/Library/Caches/Google/Chrome for Testing" \
  "$HOME/Library/Caches/ms-playwright" \
  -maxdepth 0 -newer .mac-port-scratch/before-page-run 2>/dev/null
find "$HOME/Library/Application Support" "$HOME/Library/Caches" \
  -maxdepth 1 -newer .mac-port-scratch/before-page-run -iname '*chrom*' 2>/dev/null
```

Never search deeper than this under `~/Library`, here or anywhere: a search that opens every
folder there reaches folders macOS guards (contacts, messages, other programs' data), and macOS
may then put a question on your human's screen while nobody is there. Both commands read names
only and are expected to print nothing. Two kinds of line do not count: `Caches/ms-playwright`,
Playwright's own store of browsers, when `npx playwright install` ran after the marker; and a
folder that was there before the run, which is your human's own browser's (their Chrome or
Chromium writes there while it is open). A folder with such a name that was NOT there before the
run is the fault: the suite's rule that no test touches a real home is broken on a Mac. Write the
folders' names (no path of your human's) into the status file and the first pull request for the
maintainer, tell your human at the end, delete nothing, and go on.

A silence is not a proof either. The two commands see a folder only when something was made or
removed directly in it since the marker; what was written deeper inside a folder that was there
before, they do not see. Write a silence down as exactly that, with which of the five folders were
there before.

Then sort every failing test into one of three kinds:

- (a) The test itself assumes Linux, for a reason that is not the product's: it reads `/proc` itself
  (e.g. `bootId()` and `uptimeCs()` in `test/bin/hook.test.ts`, the uptime case of
  `test/platform/real.test.ts`, the top of `test/bin/keepalive.test.ts`), opens `/dev/full` (a case
  of `test/bin/hook.test.ts`; macOS has no such device, KNOWN), needs GNU options, or tests WSL's
  keep-alive script. Skip it on a Mac, with the reason.
- (b) The product does not work on a Mac yet (e.g. the server refuses to start without a boot id).
  Skip it on a Mac with the reason "port: until M1" (or M2a, M2b, M3: the stage that makes it pass).
- (c) Anything else: find out why. A real bug is fixed (with its own test) or written into the
  status file for the maintainer; never skipped silently.

What the run will show, so that you do not take it for the product's fault: many test files name
`/proc` (`grep -rln /proc test test-page`), but most only build made-up stat lines and pass. Every
stand-in script of the suite runs under `/bin/sh`, which on a Mac is by default bash 3.2 in its
POSIX mode and not dash (KNOWN): `echo` with backslashes and details of `printf` and `read` differ.
A stand-in that fails for that is kind (a) when it is written in a test file, and gets a Mac path
when it is a helper; if one of skydeck's own sh files (`bin/skydeck`, `bin/skydeck-hook`) fails for
that, it is kind (c). A Mac's file system does not tell `A` from `a` by default (KNOWN): a case that
needs two names that differ only so is kind (a).

Rules for skips, so that they hide nothing:

- One helper decides them: add `test/helpers/mac.ts` with `onMac(reason: string): string | false`
  (the reason on a Mac, `false` elsewhere), used as `test('…', { skip: onMac('…') }, …)`, the idiom
  `test/bin/launcher.test.ts` already uses for its own skips, and `needsMac(): string | false` for
  your new tests that need a real Mac ("needs a Mac" elsewhere, `false` on a Mac). It is the only
  place a test names the platform. On Linux every `onMac` skip is `false`: the Linux counts stay
  those of `main` plus your new tests (part 8).
- Skip single cases, or one `describe` group whose cases all fail for the same reason, not files. A
  file that cannot even load on a Mac (the top of `test/bin/keepalive.test.ts` reads `/proc`'s boot
  id when it loads) may get one guard at its top that skips the whole file on a Mac, with the
  reason. Nothing else of an existing test file changes.
- Every skip is listed in the status file: file, case, kind, reason, the stage that takes it out.
  `grep -rn "onMac(" test test-page` and the list must agree.
- At the end of every stage, take out each "port: until <this stage>" skip; the case must pass.
- After a run, look for processes the suite left: `ps -ax -o pid=,command= | grep
  '[/]skydeck-test-'` lists only those whose command names a sandbox (the suite's, which you
  started). End each by its pid (`kill <pid>`), and write into the status file which test left it:
  on a Mac the suite's clean-up cannot yet tell a live process (`test/helpers/kill.ts` asks
  `/proc`).

Done when the suite on the Mac is green with every failure skipped and listed, and the facts of part
4 are in "Facts found on a Mac".

**Task 2: one parser of a process start's text.** In `src/claude/procstat.ts` (pure, beside
`procStartFromStat`), add `procStartFromLstart(text: string, zone: 'utc' | 'local'): number | null`:
the text of `ps -o lstart=` (`Www Mmm dd hh:mm:ss yyyy` in the C locale's English names, a one-digit
day after two spaces, trimmed at both ends) to whole seconds since 1970, read as UTC or as the
machine's local time; null for anything else, including a weekday that does not match the date. It
is the ONLY place that reads this text (decision 6.1): skydeck's own readings always ask `ps` under
`LC_ALL=C TZ=UTC` and use `'utc'`. Tests first (they run on Linux too): a one-digit and a two-digit
day, the end of a year, 29 February, every month name, a wrong weekday, extra words, an empty text,
a time out of range; and the local form in a child process with a set `TZ` (one with summer time),
including the hour that comes twice when the clocks go back, which reads as the earlier of the two.
Done when they pass on Linux and on the Mac.

**Task 3: a live-session file's `procStart` on a Mac.** In `src/claude/live.ts`, `procStartOf`
accepts that text too, through `procStartFromLstart`, in the form the facts found: `'utc'` where the
probe's UTC line says YES, `'local'` where only its local-time line does. Where both say YES (a Mac
whose zone is at UTC now, as in the UK in winter), take `'utc'`: the expectation that Claude Code
asks `ps` with `LC_ALL=C TZ=UTC` comes from reading Claude Code's own program on Linux (EXPECTED on
a Mac); write the form as UNSETTLED in the status file and the final report, and part 9 step 2
settles it. The digits of Linux stay as they are. If the form is local time, `docs/install.md` gets
the known limit: a session started in the hour that comes twice in autumn may show as `running` (its
live-session file not trusted) instead of `working` or `waiting`. Tests first in
`test/claude/live.test.ts`: a made-up Mac live-session file (the form from the facts, made-up
values) gives the seconds; every existing case is unchanged. Done when the parse of the probe's
masked form, filled with made-up digits, gives the expected number.

**Task 4: the process facts on a Mac.** `Proc` (`src/platform/types.ts`) is synchronous and its
Linux implementation `realProc` (`src/platform/real.ts`) reads `/proc`. Add a second implementation
beside it, built on a function that runs a program synchronously (`spawnSync`, a time limit of two
seconds, absolute paths `/bin/ps` and `/usr/sbin/sysctl` (where a Mac keeps them; the probe's `ps`
and `sysctl` lines show it), `LC_ALL=C TZ=UTC`), and let `realPlatform` use it where `system` is
`'mac'` (part 3). Shape its answers like Linux's (decision 6.1):

- `bootId()`: `sysctl -n kern.bootsessionuuid`, trimmed, in lower case, read once per process.
- `stat(pid)`: a line shaped like `/proc/<pid>/stat` whose field 4 is the parent and field 22 is
  `procStartFromLstart(start, 'utc')` (`procStartFromStat` and `parentPidFromStat` read only those
  two fields: check with `grep -rnE "procStartFromStat|parentPidFromStat|proc\.stat\(" src` before
  you rely on it). The answers come from one snapshot of all processes, `ps -A -o
  pid=,ppid=,lstart=`, taken at most once a second (once per window tick). A pid the snapshot does
  not hold is asked once by itself (`ps -o ppid=,lstart= -p <pid>`; that is as good as a new
  snapshot and cheaper) before the answer is "no such process", so that a process started after the
  snapshot is never taken for dead. `ps -p` for a process that does not exist exits 1 and prints
  nothing (EXPECTED; a test on the Mac shows it): only that is "no such process". No `ps`, a
  time-out or any other failure throws (an error, never "no process").
- The resume guard reads uncached: the Mac `Proc` gets an optional method that drops its snapshot,
  and the code that loads the rows `checkResumable` (`src/sessions/resume.ts`) judges, for `resume`,
  `new`, `restore` and the window's starts, calls it first. The same holds wherever a session is
  resumed right after its program ended: the page's Restart (`src/window/restart.ts`) ends a
  session's program and resumes it at once through the window's starts; with a snapshot up to a
  second old the program that has just ended would still count as running, and the resume would be
  refused. A wait for a process's end (`gone` in `src/window/lifecycle.ts` asks every 100 ms while a
  command stops the window's server) may see the end up to a second late through the snapshot: that
  is accepted. Test that such a wait still ends within its limit with the Mac `Proc`; if it does
  not, drop the snapshot there too.
- `cmdline`: null in M1 (decision 6.3). `memAvailableMb`, `fdTarget`, `tcpListening`: null until M3;
  each already degrades: restore counts unknown memory as enough, the window shows no tty, and
  doctor says what holds the port is not known.
- `kernelRelease()`: `sysctl -n kern.osrelease`.
- `uptimeCs()`: null, always (decision 6.1). It is a required member, read from `/proc/uptime` on
  Linux; with null, `src/sessions/reconcile.ts` and `src/window/end-session.ts` record their events
  without an uptime, as they do on Linux when it cannot be read. Do not fill it from `os.uptime()`
  or any other clock: the hook writes none on a Mac (task 5), and one process's events are ordered
  by the uptime only when all of them have one, from the same clock.
- Keep `Proc`'s contract (its comment in `types.ts`): `bootId` and `stat` return null only when the
  fact does not exist (no such process), and throw any other failure.

Measure and report the cost: the probe's `ps snapshot cost`, and one tick of the window with twenty
sessions (`src/window/tick.ts`; `holderPlace` in `src/window/mapping.ts` walks up to eight parents,
two `stat` calls each); a synchronous call holds the server's event loop while it runs.

Tests first: with a made-up runner on Linux (every answer shape: a process, none, a pid missing from
the snapshot but found when asked alone, a `ps` that fails, a `sysctl` that is missing, the snapshot
dropped, `uptimeCs()` null with no program run for it); and on the Mac with the real programs, for
the test's own process (its parent is `process.ppid`; its start is within the last day; two calls
agree) and a pid that does not exist. Done when both pass, and Linux still runs `realProc`.

**Task 5: the hook on a Mac.** `bin/skydeck-hook` reads `/proc` and `date +%s%N`. Give it a second
path, taken only when `/proc/self/stat` cannot be read (with `SKYDECK_TEST_PROC`, below, unset,
Linux runs exactly today's commands):

- the time: `date +%s%N` when it prints only digits; otherwise the source the facts showed works, in
  nanoseconds without a floating-point step: `perl -MTime::HiRes=gettimeofday -e '($s, $u) =
  gettimeofday; printf "%d%06d000", $s, $u'`, or zsh's `EPOCHREALTIME` with its dot removed and
  `000` appended;
- the process start: a new spool key `lstart=` with the text of `LC_ALL=C TZ=UTC ps -o lstart= -p
  "$CLAUDE_PID"`, as it is (the hook interprets nothing: design 5.1);
- the boot id: `sysctl -n kern.bootsessionuuid`, as it is;
- no `argv_b64` (decision 6.3);
- the uptime: nothing new. The hook's one read of `/proc/uptime` stays the line it is; on a Mac it
  fails, `uptime=` is written empty (decision 6.1), and nothing is printed: the shell's complaint
  about the missing file goes where all of `main`'s output goes (`main "$@" >/dev/null 2>&1`).

On this path the hook calls `ps`, `sysctl` and `perl` by name, as it calls `date` and `cat` today
(no absolute path, so that the suite's stand-ins replace them). If the fact run showed that a hook's
`PATH` lacks `/usr/sbin` (where `sysctl` is), the Mac path appends `/usr/sbin` to `PATH` first
(stand-ins on the sandbox's `PATH` still come first); say so in the hook's header and the design.

All of the Mac path is inside the function `main`, whose stdout and stderr go to `/dev/null`: the
choice of the path, `ps`, `sysctl`, `perl`, the `PATH` change. Outside `main` the script runs
exactly what it runs today: the one constant line a session in a window terminal is given at its
start (design 5.1), and `exit 0`. Claude Code reads a hook's stdout, so nothing a Mac program
prints may ever reach it.

In `src/claude/hookinput.ts` (`parseSpoolFile`), read `lstart` through `procStartFromLstart(…,
'utc')` when `stat` is empty (the hook always writes the `stat=` line), and take the boot id in
lower case (on Linux it already is). Old readers ignore the new key (unknown keys are ignored). An
empty `uptime` is read as none already.

For tests on Linux, let the hook take its `/proc` folder from `SKYDECK_TEST_PROC` when it is an
absolute path, as `bin/skydeck-keepalive` does: for the test of the path (`/proc/self/stat`), the
`stat` and `cmdline` of `CLAUDE_PID`, and the boot id. NOT for the uptime: an existing test
(`hookReading` in `test/bin/hook.test.ts`) holds that the hook's text names `/proc/uptime` exactly
once and swaps that text for another path, so the literal stays where it is, once. A test points
the variable at an empty folder and writes stand-ins of `ps`, `sysctl`, `date` and `perl` into the
sandbox's `bin` (`sandbox.link` finds programs only in `/usr/bin` and `/bin`, and `sysctl` is in
`/usr/sbin`). On Linux such a test still sees the machine's real uptime in the `uptime=` line: do
not expect it empty there; for the Mac path with an uptime that cannot be read, on Linux, use a
copy of the hook as `hookReading` makes one.

Update the hook's header ("only sh builtins plus date, cat, base64, mkdir and mv") and
`docs/design.md` 5.1 ("It uses only `sh`, `date`, …"): on a Mac also `ps`, `sysctl` and the time
source. Tests first in `test/bin/hook.test.ts` (new cases; the existing ones stay as they are) and
`test/claude/hookinput.test.ts`: the Mac path on Linux with stand-ins and on the Mac for real; on
the Mac the `uptime=` line is empty, stderr is empty and the exit is 0, for both events; with
stand-ins of `ps`, `sysctl` and `perl` that print on stdout and on stderr, the hook prints nothing
at all while `SKYDECK_WINDOW` is unset, and exactly its one line at `SessionStart` while it is `1`.
Measure the hook on the Mac: `SessionEnd` hooks share about 1.5 s (design section 14). Done when
they pass, the hook's Linux tests are unchanged and green, and the hook's time on the Mac is
written into the status file.

**Task 6: liveness end to end.** First the suite's own helpers, which read `/proc` themselves: the
stand-in program (`test/fixtures/standin/standin.ts` reads `/proc/self/stat` and `/proc/self/limits`
when it starts, so every test that starts it fails on a Mac), `test/fixtures/fake-serve/`, and
`procStartOf` in `test/helpers/keeper.ts`. Give each a Mac path (the same process start, through
`ps` and `procStartFromLstart(…, 'utc')`; no limits file on a Mac), Linux unchanged.

One more helper reads `/proc`: the stand-in of a login shell (`loginShellStandin` in
`test/helpers/shell-standin.ts`) records each of its starts from `/proc/$$/environ`,
`/proc/$$/stat`, and the links `/proc/$$/fd/0`, `/proc/$$/fd/2` and `/proc/$$/cwd`. Every test of
doctor's fresh login shell uses it (`test/cli/fresh-shell.test.ts`,
`test/cli/commands/doctor-window.test.ts`), so without a Mac path nothing tests that shell on a
Mac. Give it one: the environment through the dump the probe showed to work (`/usr/bin/env -0`),
the folder through `pwd -P`, the process's group through `ps -o pgid= -p $$`; what a Mac cannot
tell this way (what its input and its stderr are) is written empty, and only the cases that read
exactly that are skipped, as kind (a). The cases of the real runner's `newSession` and `killGroup`
in `test/platform/real.test.ts` read `/proc/<pid>/stat` themselves: kind (a). Add Mac cases of your
own for the two (`needsMac`): a child started with `newSession` leads a group of its own (`ps -o
pgid= -p <pid>` prints its own pid), and with `killGroup` the `sleep` the child started is gone at
the time limit.

Then: with tasks 2 to 5, a session's start from the hook, from its live-session file and from
`Proc.stat` must be the same number, or every session shows as not running (`isAlive`,
`isLiveFileTrusted` in `src/claude/live.ts`). This is M1's gate: skydeck's reading of a running
session's start equals the live file's. Test it on the Mac end to end: the real hook (Mac path) with
`CLAUDE_PID` set to a process the test started, ingest, then `isAlive` true; and a made-up
live-session file with that process's real `ps` text, then `isLiveFileTrusted` true. Also: a reboot
is seen (a second boot id), `checkResumable` (`src/sessions/resume.ts`) refuses a session that runs.
Done when `skydeck ls --json` in a test sandbox shows the right states for stand-in sessions; the
gate is seen for real only in part 9, step 2.

**Task 7: install and doctor on a Mac.** `skydeck install` refuses where there is no boot id
(`hasBootId`, `NO_BOOT_ID` in `src/cli/commands/install.ts`): with task 4 it stops refusing on a Mac
by itself. Change its text so that it no longer says macOS is unsupported, and its test
(`test/cli/commands/install-unsupported.test.ts`) with it. In `doctor`, `systemLine`
(`src/cli/commands/doctor.ts`) prints `system: <name of /etc/os-release>, Linux <release>`: on a Mac
it must say macOS and its version and the kernel's release, and on Linux stay byte for byte the
same. Take the version from `/System/Library/CoreServices/SystemVersion.plist` (its
`ProductVersion`; the file `sw_vers` reads, EXPECTED to be XML: check it on the Mac) through
`platform.files`, the way `/etc/os-release` is read: no new `Proc` member. Then search the texts a
user reads for the words of Linux and Windows (`grep -rnE "/proc|apt install|WSL|Windows|Edge" src`,
and `grep -rnw PC src`): each one a Mac user can see must be true on a Mac, and stay as it is on
Linux. The command line's are this task's (e.g. the error of `hasBootId`, "cannot read the boot id
(/proc/…)" in `restorePlan`); the window's are M2a's and M2b's (e.g. `PYTHON_MISSING` in
`src/window/terminals.ts`, "its /proc entry" in `src/cli/window-checks.ts` and
`src/window/lifecycle.ts`, the part of doctor's help text in `src/cli/commands/doctor.ts` that names
Edge). Tests first: the refusal's new text where there is no boot id; a Mac's `system:` line with a
made-up `SystemVersion.plist`; the Linux line unchanged (its existing tests in
`test/cli/commands/doctor-versions.test.ts` stay as they are).

In this task too, the developer tools (decision 6.9). skydeck starts `git` and `python3` by name:
`git` for its own version (`src/cli/version.ts`), for `skydeck update` and for the window's check
for a newer skydeck (`src/update/git.ts`, which the window's server runs unasked, at its start and
then as often as `window.updateCheck` says: every hour by default), `python3` for doctor
(`src/cli/python.ts`) and for the window's server and keepers. On a Mac the name leads to
`/usr/bin/git` or `/usr/bin/python3` unless another one is earlier on `PATH`, and without Apple's
developer tools those two are stubs that open an install window (part 2.1). Build ONE guard in the
platform layer, beside the Windows guard of `src/platform/real.ts` and judged like it, after the
`PATH` lookup: on a Mac, a program that resolves to `/usr/bin/git` or `/usr/bin/python3` is not
started while the developer tools are missing, and the run fails as it does for a program that is
not there, so that every caller's words for a missing git or python3 apply. Whether they are missing
is asked only when one of the two paths is about to be started: `/usr/bin/xcode-select -p` prints
the developer folder or fails, and installs nothing (KNOWN: its manual page; the probe rests on the
same). They are missing when it fails, or when the folder it prints holds no `usr/bin/git` (that a
Mac without them answers so is EXPECTED: your human's Mac has them, so only the stand-ins below show
it). An answer that they are there is kept for the life of the process; an answer that they are
missing is asked again at the next start, so that a server sees tools installed since. doctor names
the absence: a check added to `CHECKS` in `src/cli/commands/doctor.ts`, in the group `Recording`
after `Node.js`, which on a Mac without them prints one `problem` line saying that Apple's developer
tools are not installed, that skydeck needs their `git` and `python3`, and the command `xcode-select
--install`; with them, and on Linux, it prints nothing. One start of a stub is left in M1: the
launcher (`bin/skydeck`) starts the window's server through `/usr/bin/python3`, and it is M2a task 3
that gives it its Mac path. Build no second guard in sh for it; the window is not offered on a Mac
in M1 (task 8), and M1's pull request names this as a known limit: `skydeck window` on a Mac without
the developer tools opens Apple's install window. Tests first, all on Linux: the guard's rule as a
pure function given the resolved path, the system and the developer folder's answer (tools missing:
refused, for both programs; tools there: started; `/opt/homebrew/bin/git`: started whatever the
tools; on Linux `/usr/bin/git` is started as today and nothing is asked); the real runner with a
fake Mac system, a stand-in `xcode-select` that fails and stand-ins of the two stubs that leave a
mark when run: no mark; once the stand-in `xcode-select` answers with a folder that holds a `git`,
the program is started, and `xcode-select` is not asked again after that; doctor's line on a fake
Mac platform, and no line on Linux.

Done when they pass, and each text the search found is true on a Mac or listed for M2a or M2b.

**Task 8: the documents.** Each says what is true at the end of M1 (the window not yet on a Mac):

- `README.md`, "What you need": the command line works on a Mac; the window follows.
- `docs/install.md`, "Prerequisites": its first item says that macOS is not supported and that
  install refuses there; a Mac needs Apple's developer tools (`xcode-select --install`), and
  without them doctor says so. That zsh users put `~/.local/bin` on `PATH` in `~/.zshrc` is in the
  guide already (its "Install" part names `~/.zshrc` beside `~/.bashrc`): check it, add nothing.
- `docs/install.md`, the known limits of the command line on a Mac, where a user will look for
  them: launch flags are not read (6.3); a copy of a session that Claude Code's background feature
  makes (agent view, `/bg`) shows as a session of its own, not as a copy of its original, because
  a copy is told by its process's arguments (6.3); and one process's events are ordered by the
  wall clock alone, so a clock that steps back between two events that follow each other closely
  (the end and the start of a `/clear`) can put them in the wrong order (6.1). If task 3 took the
  local form, the hour that comes twice (task 3). Write the same limits into the status file.
- `docs/design.md`: 3 (the words "boot" and "process"); 5.1 (the hook's programs; that all of its
  Mac path runs inside `main`); 5.2, the table of keys (the new key `lstart`; on a Mac `uptime`,
  `stat` and `argv_b64` are empty or absent, and `boot_id` and `time_ns` come from other
  programs); 5.3 "Copies" (on a Mac no copy is recorded in M1, at ingest or at reconcile: both
  read the arguments) and "Order" (on a Mac no event has an uptime, so one process's events are
  ordered by (`time_ns`, `id`)); 5.5 (a start on a Mac is whole seconds from `ps`); 8 (install no
  longer refuses on a Mac: its sentence on macOS; the developer tools and doctor's line); 14 (the
  Mac's `procStart`); 16 (macOS is no longer left out of the command line).
- `AGENTS.md` part 1, step 1 (its `Darwin` line: the commands work on a Mac, the window does not
  yet; keep the file's length: change words, add no lines; `test/agents-md.test.ts` checks every
  command it names). `docs/quick-start.md` stays as it is in M1: it is about the window, which
  still needs WSL.
- One note in `docs/news/` (part 3): the command line on a Mac.

Done when each says so and the suite is still green.

**Task 9 (last): a macOS job in the checks.** In `.github/workflows/ci.yml`, add a job `unit
(macos)` on `macos-latest`. It runs whenever the workflow runs, so on every pull request too: no
`if:`. Shape it like the `unit` job beside it:

- the same steps: checkout and setup-node through the same two actions, pinned to the same
  commits (copy the two `uses:` lines of the `unit` job as they are at your commit, with their
  commit id and version comment; never a tag such as `@v4`), Node.js `'24'` with the npm cache,
  `npm ci`, then `npm test`;
- three shards: its own `shard: ['1/3', '2/3', '3/3']` list in its matrix (with `fail-fast:
  false`), and on the test step `TMPDIR: /tmp` and one `NODE_OPTIONS: --test-shard=${{
  matrix.shard }}` line. The lint job's step "Check the shard lists" fails unless the file has as
  many such lists as such lines and each list is exactly 1/n to n/n, and on any `include:` or
  `exclude:` anywhere in the file: use neither, and no second Node.js version;
- two limits: `timeout-minutes: 20` on the test step (a step that reaches its limit fails the job;
  a job that reaches its own is only cancelled) and `timeout-minutes: 25` on the job.

Update the workflow's header comment, which lists the kinds of job ("Three kinds of job run side by
side…"): it gains the macOS job, what it runs and that every pull request runs it. The page suite
on macOS is M2a's. Done when the fork's run (part 7) shows the three macOS shards green beside the
Linux jobs.

M1 is done when the suite is green on the Mac with no "until M1" skip left, and the tests of tasks 2
to 7 pass on the Mac and (with stand-ins) on Linux.

### M2a: the window's server and terminals, opened by a printed address

Goal: `skydeck window --print-url` on a Mac starts the server and prints an address; opened in
Chrome, it shows the sessions and their terminals, and sessions can be started, resumed and typed
into there. Read `docs/design-step-2.md` 4 (processes), 5.2 (starting the server, and what `skydeck
window` and doctor compare of the environment), 7.1 (the keeper), 7.4 (a terminal's environment),
7.7 (keeper versions), 7.10 (a session's shell), 8.1 (server and keeper), 12.14 (the tour) and 16.5
(the check for a newer skydeck, and updating).

**Task 1: the keeper on a Mac** (`bin/skydeck-keeper`, python3 3.9). Its Mac path is taken where
`/proc/self/stat` cannot be read; for tests on Linux it takes its `/proc` folder from
`SKYDECK_TEST_PROC`, as the hook does (M1 task 5). It calls `ps` and `sysctl` by name, as the hook
does:

- `proc_start(pid)` reads `/proc/<pid>/stat`: on a Mac it runs `ps -o lstart= -p <pid>` under
  `LC_ALL=C TZ=UTC` (the same text Node and the hook read) and turns it into whole seconds with
  `calendar.timegm(time.strptime(text, "%a %b %d %H:%M:%S %Y"))`, never through `ctypes` and
  structure offsets (a wrong offset would make live keepers look dead). `ps` exiting 1 with no
  output means no such process and raises as the Linux read does; any other failure raises too.
- `boot_id()`: `sysctl -n kern.bootsessionuuid`, in lower case.
- `Keeper.accept` checks the peer with `socket.SO_PEERCRED`, which python on a Mac does not have
  (EXPECTED; the probe says): the `AttributeError` is not caught today and ends the keeper. On a Mac
  use libc's `getpeereid` through `ctypes` (a function with two integer results, no structure to lay
  out); if the probe says it is missing, stop this item and write it down.
- `main` calls `prctl(PR_SET_DUMPABLE, 0)`, which a Mac does not have (today it only logs
  "dumpable"): on a Mac set the keeper's own core limit to 0 (`resource.setrlimit`) instead.
- What the keeper says does not change, so neither does its version (`KEEPER_VERSION`, 4 at
  d3bb967; `docs/design-step-2.md` 7.7): the Mac path changes how it reads facts, not its messages.
  Its hang-up `E` (SIGHUP, then SIGCONT, to its own program) is plain POSIX and works on a Mac
  (EXPECTED; the keeper tests show it). Version 4 brought a session's shell (a spec with a `file`,
  run with an `argv[0]` such as `-zsh`): nothing in it reads Linux (EXPECTED;
  `test/keeper/shell.test.ts` on the Mac shows it).

The two old keepers kept as fixtures get no Mac path, and their cases are of kind (a) of M1 task 1:
`test/fixtures/keeper-v2/skydeck-keeper` (used by `test/window/terminals-end.test.ts`) and
`test/fixtures/keeper-v3/skydeck-keeper` (used by `test/window/terminals-old-keeper.test.ts`).
They are files as they were released, and no Mac ever ran one.

One case to watch, `test/keeper/exit.test.ts` ("what the pty still holds when the program is reaped
comes before X"): the keeper reads what the pty still holds once its program has ended (`check_exit`
and `DRAIN_READS` in `bin/skydeck-keeper`), and whether a Mac's pty keeps that is not known. If the
case fails on the Mac, the keeper loses a program's last output there: a fault of the product, kind
(c), not a test's assumption. Look for the fix in the keeper's Mac path; if you find none, skip the
case on a Mac with the reason "a Mac's pty drops a program's last output: known fault", and name it
in the pull request and the final report.

Tests first: on Linux with `SKYDECK_TEST_PROC` and stand-ins of `ps` and `sysctl`, the keeper's pid
line carries the seconds `procStartFromLstart(text, 'utc')` gives for the stand-in's text and the
lower-case boot id; on the Mac the keeper tests (`test/keeper/`) run for real, and one compares the
keeper's number for a process with `procStartFromLstart` of `ps` for the same one. Keep `python3 -m
py_compile bin/skydeck-keeper` clean (CI's lint runs it). Done when the keeper tests pass on the Mac
and nothing changed for them on Linux.

**Task 2: the socket path limit.** `SOCKET_PATH_LIMIT` is 108 in two places
(`src/window/runtime.ts`, `src/window/terminals.ts`), and doctor's `checkRuntimeDir` judges by it. A
Mac allows 103 bytes (its `sun_path` is 104 with the final zero; KNOWN). Make it one value that
follows from `platform.system` (part 3): 104 on a Mac and 108 elsewhere, in the same "refused when
at least the limit" sense. Tests first: with a fake platform whose `system` is `'mac'`, a 104-byte
path is refused by `prepareRuntimeDir`, by the terminals and by doctor, and a 103-byte one is taken;
with none, every existing case is unchanged. Done when they pass on Linux and on the Mac.

**Task 3: the launcher's `serve` on a Mac.** `bin/skydeck` starts `serve` through `/usr/bin/python3`
to set a one-byte core limit (the reason is WSL's crash collector, in its comment). On a Mac no core
file is written by default (the soft limit is 0; EXPECTED), so where `/proc/self/stat` cannot be
read (with the same `SKYDECK_TEST_PROC` for tests) start node directly, unset `SKYDECK_CORE_SOFT`,
and write no log line about python. doctor's `checkCoreLimit` (`src/cli/window-checks.ts`) says on a
Mac that none is needed. The launcher's tests of the python path (`needsUsrBinPython3` in
`test/bin/launcher.test.ts`) test the Linux path: from this task on, skip them on a Mac with that
reason. Tests first, beside them: the Mac path on Linux (`SKYDECK_TEST_PROC` at an empty folder:
node is started directly, no python runs, nothing is logged) and on the Mac for real.

The server itself starts `python3` (for its status, `pythonOf` in `src/window/server.ts`, and for
every keeper) and `git` (the check for a newer skydeck, `src/window/updates.ts`, at its start and
then every hour by default), with nobody at the keyboard. Both go through the guard of M1 task 7, so
a Mac without the developer tools never gets the install window from a server. Test it here: a
server on a fake Mac platform without the developer tools, with stand-ins of the two stubs that
leave a mark when run; after its start and one check for a newer skydeck no mark is there, and the
server says what it says for a python3 and a git that are not there. Done when all of these pass.

**Task 4: no keep-alive, no interop on a Mac** (decision 6.6). `createKeepAlive`
(`src/window/keepalive.ts`) knows two ways today: mode `off`, and WSL; without `WSL_DISTRO_NAME` it
gives state `failed` ("WSL_DISTRO_NAME is not set…"), and the page then shows "WSL is not kept
running" in its title bar for good. Add a third branch: where `platform.system` is `'mac'`, the
state is `off`, nothing is started, and the page shows nothing; doctor's `checkKeepAlive` says that
a Mac needs no keep-alive (that line is M2b task 5's). The interop link (`src/window/interop.ts`)
finds nothing on a Mac and removes its link: harmless; leave it. Tests first: `createKeepAlive` with
a fake Mac platform gives `off` and starts no program, whatever `window.keepAlive` says; every
existing case unchanged.

From this stage on a Mac user can have used the window, and from then every `problem` line of
doctor's Window group counts toward its verdict and its exit code (`view.used` in
`src/cli/commands/doctor.ts`). The checks of WSL and Windows would report problems that are not
true on a Mac. Until M2b task 5 gives each its Mac words, `checkDrive`, `checkEdge`,
`checkProfileFolder`, `checkKeepAlive` and `checkInterop` (`src/cli/window-checks.ts`) report
nothing where `platform.system` is `'mac'`. Test: doctor on a fake Mac platform whose window was
used prints no line of the five, and its verdict counts none. Done when all of these pass.

**Task 5: a terminal's environment, and the comparison.** A session's program and a session's shell
get their environment from `programEnvironment` and `shellEnvironment` (`src/window/env.ts`), which
share one cleaning, `cleanedEnvironment`: it drops the variables of the terminal that started the
server (`TERMINAL_VARIABLES`, `TERMINAL_PREFIXES`). A Mac terminal sets variables of its own for
each tab or window: `TERM_SESSION_ID` (Apple's Terminal; KNOWN), and, of the probe's list,
`ITERM_PROFILE`, `__CFBundleIdentifier` and `LaunchInstanceID` (EXPECTED; the probe's `here: yes`
shows each). Left alone, every session of the window would carry those of the tab that `skydeck
window` was typed in; and `skydeck window` typed in another tab, and `skydeck doctor`, would name
them as a difference between that terminal and the window's server, every time
(`sayEnvironmentDifference` in `src/cli/env-diff.ts`, `checkEnvironment` in
`src/cli/window-checks.ts`).

Add `TERM_SESSION_ID` always, whatever the probe said of it, and each of the other three that the
probe showed set, to BOTH lists, for every system and not for a Mac alone: to `TERMINAL_VARIABLES`
in `env.ts`, and to `SKIPPED_NAMES` in `src/window/env-compare.ts`, in its block of the names that
say which terminal a process runs in. This is the one place where a list is the same on every
system (part 3): an existing test (`test/window/env.test.ts`, "the skip list holds every name
env.ts names, and names none it dropped") reads the text of `env.ts` and fails when the two lists
differ, so a list of a Mac's own cannot be had without changing it; and on Linux and WSL no
terminal sets these four names, so nothing changes there. That test finds in `env.ts` only names
written in capitals. A name with small letters (`__CFBundleIdentifier`, `LaunchInstanceID`)
therefore goes into `TERMINAL_VARIABLES` and, in `env-compare.ts`, into `NO_REASON_NAMES` (which
`SKIPPED_NAMES` takes in whole, and which the test does not look for in `env.ts`): in the other
block the test would say that `env.ts` no longer names it. One of the three that says `no` (the
probe ran under another terminal program, or under none: 4.1) is not added: name it in the report
as not seen.

Four more are left exactly as they are, in both files, because they exist on Linux too, so that
dropping them from a session's environment would change Linux: `GHOSTTY_*` (a Ghostty user there
has it; the comparison skips it on every system already, `NO_REASON_PREFIXES`), `COLORFGBG`
(Konsole and rxvt set it there), and `LC_TERMINAL` and `LC_TERMINAL_VERSION` (iTerm2 names them
`LC_…` so that ssh carries them into a Linux or WSL shell). The probe says whether the last three
are set; write that into the report, with the question whether skydeck should drop them.

Tests first, as new cases in `test/window/env.test.ts`: each added name is gone from what
`programEnvironment` and `shellEnvironment` return, and `isSkipped` says true for it; two
environments that differ only in the added names show no difference (`environmentDifference` of
their two `digestEnvironment`s is empty). Done when they pass, and the test that ties the two lists
is green as it was.

**Task 6: the window's words, and its fonts.** The page has no way to know which system its server
runs on. Give it one: a field in the first message the server already sends, `welcome`
(`WelcomeMessage` in `src/window/protocol.ts`, sent by `welcome` in `src/window/pages.ts`):
`system?: 'mac'`, sent only where `platform.system` is `'mac'`. Absent means Linux, so on Linux and
WSL the message is byte for byte what it was. The page keeps it when the welcome comes (`welcomed`
in `web/app.js`) and never asks the browser which system it is on. It decides three things by it
and nothing else: which words it shows, which fonts draw the terminal (below), and which key opens
a link (M2b task 4).

The words. The texts of the window and its server that name things of Linux or Windows must be true
on a Mac and stay as they are on Linux. On the server: `PYTHON_MISSING` in `src/window/terminals.ts`
("sudo apt install python3"; on a Mac name the developer tools), "its /proc entry" in
`src/window/lifecycle.ts`, and what `grep -rnE "/proc|apt install|WSL|Windows|Edge" src/window web`
and `grep -rnw PC src/window web` find (leave the comments out: a comment that explains Windows is
not a user's text, and neither is a function named `startEdge`). In the page the texts sit in
modules of their own, whose tests hold the words of today word for word; each gets a Mac wording
beside the one it has, chosen by the system, and the one it has stays: `web/update-text.js` (three
texts say "in a WSL terminal"), `web/tour-text.js` ("A restart of the PC or of WSL ends the running
sessions."), `web/switcher.js` ("…until WSL restarts"), `web/app.js` (the text of a server that is
not answering, and the text that WSL has restarted), `web/index.html` ("WSL is not kept running",
which a Mac never shows: task 4). The words of the settings screen and the words about Edge are
M2b's (its tasks 2 to 4). Tests first, for each text on a Mac and on Linux: new cases beside the
existing ones in `test/web/`, and none of those changed.

The fonts. The terminal is drawn with `"Cascadia Mono", "Cascadia Code", Consolas, monospace`
(`FONT` in `web/terminal-view.js`, and `--term-font` in `web/style.css`), which are fonts of
Windows: a Mac as it ships has none of them (KNOWN), and Chrome would draw the terminal in its
default fixed font. On a Mac the list is `Menlo, Monaco, monospace` (both ship with macOS: KNOWN).
Like the list of today it names no symbol and no emoji font and ends in `monospace`, so that what
the fonts lack comes from the system's fallback. The page takes it from the welcome's field: for
xterm.js and the measuring in `web/terminal-view.js`, and as `--term-font` on the page's root
element, set from JavaScript and NOT declared in a style sheet: `test/web/term-font.test.ts` holds
every `--term-font` of every style sheet to the one list, and a page test holds the list of today as
the computed font; both stay as they are. `test/web/term-font.test.ts` also reads the line `const
FONT = '…';` of `web/terminal-view.js` by its shape: leave that line as it is, and give the Mac's
list a constant of its own beside it. Check that each place that reads the list (the terminal's
`fontFamily`, the measuring) does so after the welcome; where one does not, set it again when the
welcome comes. Other style rules name the Windows fonts in a `font` of their own (`grep -n Cascadia
web/*.css` shows them); on a Mac they fall to `monospace`, which does for the short ids they draw:
leave them. Tests first, in `test-page/`: with a server whose platform says `'mac'`, the terminal's
computed font family starts with Menlo; with any other, it is today's list. How the text looks is
seen in part 9, step 3.

The documents, in this task too: `docs/install.md` (on a Mac the window opens by `skydeck window
--print-url` in Chrome; `skydeck window` itself does not start the browser yet),
`docs/design-step-2.md` (the sections this stage's tasks changed: 4, 5.2, 6.1, 7.1, 7.4, 7.7, 8.1,
8.2 for the welcome's field, 12.6 for the fonts), `AGENTS.md` part 1 and `docs/quick-start.md`
where a sentence of theirs is no longer true at the end of M2a, and one note in `docs/news/` (part
3). Done when the tests pass and each document says what is true at the end of M2a.

**Task 7 (last): the page suite on macOS in CI.** A job `page (macos)` on `macos-latest`, shaped
like the `page` job the way M1 task 9 shaped `unit (macos)` like `unit`: it runs whenever the
workflow runs (no `if:`), with the same pinned actions, Node.js `'24'`, `npm ci`, its own `shard:
['1/3', '2/3', '3/3']` list and one `NODE_OPTIONS` line, `TMPDIR: /tmp`, `timeout-minutes: 20` on
the test step and 25 on the job, and no `include:` or `exclude:`. Its steps: `npx playwright
install chromium` (no `--with-deps` on a Mac), then `npm run test:page`. The page job's step that
reads `/etc/os-release` for its cache key does not work on a Mac, and Playwright keeps its browsers
in `~/Library/Caches/ms-playwright` there, not `~/.cache/ms-playwright`: use `sw_vers
-productVersion` and that folder (with the cache action pinned as the `page` job pins it), or no
cache. The workflow's header comment gains this job too. Done when the fork's run shows its three
shards green.

M2a is done when the window and keeper tests and the page suite pass on the Mac with no "until M2a"
skip left. (You never open the real window: part 9 does.)

### M2b: `skydeck window` starts the browser; links; doctor's window checks

Goal: `skydeck window` on a Mac opens skydeck in an app window of Chrome, links in it open in the
default browser, and `doctor` and the settings screen describe the window in a Mac's words. Read
`docs/design-step-2.md` 5.1, 5.3, 5.4, 9.6, 12.13 (the settings screen), 16.3, 16.4.

**Task 1 (first): the suite can never start a real browser or `open`.** The platform refuses Windows
programs while `SKYDECK_TEST_NO_WINDOWS=1` (the "Windows guard" in `src/platform/real.ts`; every
sandbox sets it). Make it refuse `/usr/bin/open` too, and any program that is an application's own:
one whose path holds `.app/Contents/MacOS/`, as every browser's does (Google Chrome, Chromium,
Microsoft Edge, Brave, Arc), wherever its `Applications` folder is. Not every path under
`/Applications/`: the developer tools of an installed Xcode live there
(`/Applications/Xcode.app/Contents/Developer/usr/bin/git`), and a sandbox's `git` or `python3` may
be a link to them (M1 task 1). Both are judged after the `PATH` lookup and through links, as the
Windows guard judges programs under `/mnt/`, with a test. Every test of this stage uses stand-ins
(as `test/fixtures/fake-edge/` stands in for Edge). Done when the test shows both refused while the
guard is on and a program under an `Xcode.app/Contents/Developer/` started, and every existing case
of the guard is unchanged.

**Task 2: `window.browser`, in the file and on the settings screen** (decision 6.4). In
`src/platform/config.ts` (`WindowConfig`, `DEFAULT_CONFIG`, the `window` case of `parseConfig`): a
new key, an absolute path to a Chromium-family browser or null (its default), valid on every system.
`parseConfig` is given the system by each of its three callers: `loadConfig` in the same file (which
`src/sessions/deck.ts` calls with the platform at hand), and the two in `src/window/settings.ts`
(the one that reads the file for the settings screen, and the one that checks a change before it is
written): a caller left out would judge a Mac's file by WSL's rules. Both `window.browser` and
`window.edge` in one file is an error that names both (`window.edge` has a default, so `parseConfig`
must tell a key the file sets from a default). A `window.edge` in a Mac's file is an error that
names `window.browser`. `window.profileDir` keeps its rule on WSL; on a Mac it may be null
(skydeck's own folder, `<state folder>/browser-profile`) or an absolute path.

Which program is "the browser" is answered in ONE place. Add to `src/platform/config.ts` a pure
function `browserProgram(window, system)`: a set `window.browser`; else, on a Mac, Google Chrome at
`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`; else `window.edge`. Nothing else
reads `window.edge` to start a program or to check one. Three places do today (find them again with
`grep -rnw edge src/window src/cli src/platform`, and read every hit), and each goes through the
function: `startEdge` in `src/window/edge.ts` (the window's start: task 3), `openLink` in the same
file (a link, with `window.links: "edge"`: task 4), and `checkEdge` in `src/cli/window-checks.ts`
(doctor: task 5). So on WSL a set `window.browser` stands in `window.edge`'s place everywhere: it is
written as `window.edge` is (the path, seen from WSL, of a Chromium-family browser on the Windows
side), started exactly as Edge is (the same arguments, the same profile folder rule), given a link
where `window.links` is `"edge"`, and checked by doctor. This is the one branch of this port that
WSL can take (part 3), and only a file that sets the new key takes it.

The words do not follow the key: a line that calls the browser Edge goes on calling it Edge on
WSL, whatever program the key names. One kind of line does change, and only with the key set: a
line that advises setting `window.edge` (`startEdge`'s "Edge was not found at …; set window.edge
in …", and two of `checkEdge`'s) then names both keys and says which one the file sets. Followed
as it reads today, it would lead a user who has set `window.browser` into the error for both keys.

The settings screen (`docs/design-step-2.md` 12.13) is built from one table, `SETTINGS` in
`src/window/settings.ts`, which must hold a row for every key of the configuration (a key without
one does not compile). Give `window.browser` its row: shown only, naming a program, as
`window.edge`'s is; its words say what the key does on the system the reader is on. On a Mac the
screen must offer nothing that is WSL's: there the server leaves out of what it sends
(`SettingsPayload`) the rows `window.keepAlive` (the switch "Keep WSL running" of
`web/settings-short.js`), `window.edge`, and `window.links` (the choice "Open links in", whose only
other value, Edge, is an error on a Mac: task 4), and it refuses a change to one of them; the row
`window.profileDir` gets a Mac's words (today: "an absolute Windows path"). The page shows no
entry whose row did not come; where `web/settings-short.js` would show one all the same, that is
this task's to change. On WSL the screen is what it was, plus the one new row.

Tests first. In `test/platform/config.test.ts` (its table of bad values): `window.browser` relative
or not a string; both keys; on a Mac `window.edge` set, `window.profileDir` absolute and relative;
the defaults on each system. In `test/window/settings.test.ts` and `test/web/settings-short.test.ts`
(new cases): on a fake Mac platform the three rows are not sent and a change to one is refused, the
row of `window.browser` is there, and the profile folder's words are a Mac's; a file with
`window.edge` is refused through each of the three callers on a Mac and taken on WSL. For
`browserProgram`, in `test/platform/config.test.ts` too: its answer on each system with
`window.browser` set and not set.

Existing tests that hold the configuration's keys gain the new one, a line at each place, and
nothing else of them changes (part 3's fourth exception). `test/platform/config.test.ts` holds the
window's keys three times (the defaults of an empty object, the case that sets every window key, and
the literal of `DEFAULT_CONFIG`), `test/window/settings.test.ts` in its list `SHOWN_ONLY`. In the
case that sets every window key the new key goes into the expected value only, as null: the case's
file sets `window.edge`, and a file with both is an error. Find the rest with `npm run typecheck`
before any run: the key is a required member of `WindowConfig`, so every test and helper that builds
a whole configuration fails the type check until it names it. Done when they pass and every other
existing case is unchanged.

**Task 3: starting the browser on a Mac.** `launchWindow` (`src/cli/window-open.ts`) calls
`startEdge` (`src/window/edge.ts`), which starts the program through `startWindowsProgram` with the
C: drive as its folder and builds its arguments with `edgeArgs` (`src/window/windows.ts`). Beside
them, a Mac launcher: the browser path itself (not `open -a`, so that a failure is seen), the same
four arguments (`--app=…`, `--user-data-dir=<profile folder>`, `--no-first-run`,
`--no-default-browser-check`), the home folder as its folder. The words a Mac user reads name the
browser, not Edge: the launch errors in `edge.ts`, "Edge was started, but no window connected…" in
`window-open.ts`, `skydeck window --help` (`src/cli/commands/window.ts`), and uninstall's line
naming the profile folder (`showProfileFolder` in `src/cli/commands/uninstall.ts`, which reads only
`C:\…` paths today). On WSL `startEdge` starts what `browserProgram` answers (task 2); every text
stays as it is while `window.browser` is not set, and with it set only the line that advises
setting a key changes. Tests first, with a stand-in browser (a script like
`test/fixtures/fake-edge/` that records its arguments and folder): on a Mac the arguments, the
folder, the profile folder made under the state folder, a missing browser named in the error, and
uninstall naming the Mac folder; on WSL (new cases in `test/window/edge.test.ts`) with
`window.browser` set, that program is started with the arguments and the folder Edge gets, a
missing one gives the line that names both keys, and without the key every existing case is
unchanged. Done when they pass, on Linux with a fake Mac platform and on the Mac.

**Task 4: links** (decision 6.6). `openLink` (`src/window/edge.ts`) uses `rundll32.exe` or Edge. On
a Mac: `/usr/bin/open <link>` (the link is already limited to http and https by `linkToOpen` in
`src/text/link.ts`, so it never starts with `-`). `window.links: "edge"` on a Mac is an error that
names `"default"`. The words for a link that could not be opened (`LINK_FAILED` in
`src/window/actions.ts`) name Edge and `window.links "edge"`: on a Mac they name neither. On WSL,
`openLink` with `window.links: "edge"` starts what `browserProgram` answers (task 2), with the
link as its only argument as today: with `window.browser` set, that program; the words stay.

The key. In the window's terminal a link opens at a click with Ctrl held (`web/terminal-view.js`
asks `event.ctrlKey` at two places: a link a program marks, and plain text that looks like an
address), and the page says so ("Ctrl+click it again to open it" there, "Ctrl+click" in
`web/help.js`). On a Mac, Ctrl+click is the system's secondary click (KNOWN), so there the key is
Cmd: `event.metaKey` at both places, and "Cmd+click" in both texts, chosen by the welcome's field
(M2a task 6). This is the one key that differs on a Mac (decision 6.5); on Linux and WSL nothing
changes.

Tests first: with a fake Mac platform, the program and arguments `openLink` starts (a stand-in,
never the real `open`: task 1), and the two errors' words; on WSL with `window.links: "edge"` and
`window.browser` set, that program is started with the link, and without the key Edge, as every
existing case has it; for the key, beside the existing link
tests of the page (`grep -rlE "ctrlKey|Ctrl.click" test test-page` shows them): with a server
that says `'mac'`, a click with Cmd held opens the link and one with Ctrl held does not, and the
two texts say Cmd; with any other server, every existing case as it is. Done when they pass.

**Task 5: doctor's window checks on a Mac.** `WINDOW_CHECKS` (`src/cli/window-checks.ts`):
`checkDrive`, `checkEdge`, `checkProfileFolder`, `checkKeepAlive`, `checkInterop` and
`checkCoreLimit` are about WSL and Windows, and on a Mac report problems that are not true (since
M2a task 4 five of them report nothing there: this task gives each its lines). On a Mac: no C:
drive or interop line; the browser check names the browser and its config key; the profile check
names the Mac folder; the keep-alive line says that none is needed on a Mac, and the truth beside
it: while the Mac sleeps, every session stands still until it wakes (decision 6.6). The others of
the list:

- `checkPort` stays `info` until M3, but its words name a Linux file ("/proc/net/tcp cannot be
  read…"): on a Mac it says that what holds the port is not known, without the file.
- `checkEnvironment`, inside the window, starts the account's login shell once and asks it for its
  environment with `/usr/bin/env -0` (`commandText` in `src/cli/fresh-shell.ts`). Where the probe
  said `/usr/bin/env -0: yes`, nothing changes. Where it said `no` or `no env there`, doctor would
  say on that Mac that a fresh login shell "printed no environment" and blame the user's startup
  files for skydeck's own command: give `commandText` a Mac form that prints the same list (each
  variable, then a zero byte) through `/usr/bin/perl`, test it in `test/cli/fresh-shell.test.ts`
  with awkward values (a newline, an `=`, non-ASCII), and say so in the report. Where the probe's
  login shell line said anything but `zsh`, `bash` or `fish`, doctor starts no shell on that Mac and
  says why, in words that are true there already: change nothing, and say it in the report. Either
  way part 9, step 4, shows it with the real shell.
- `checkUpdate` reads only what the server's last check stored, and its lines name nothing of a
  system: test that they are the same on a fake Mac platform, and change nothing.
- doctor's own help text (`src/cli/commands/doctor.ts`) lists Edge among what the window needs: on
  a Mac it names the browser.

On WSL `checkEdge` checks what `browserProgram` answers (task 2). With `window.browser` not set,
every line of doctor on Linux and WSL stays byte for byte the same. With it set, the lines keep
their words (`Edge: <the program>` when it is there) but name that program, and the two that advise
setting `window.edge` name both keys and say which one the file sets.

Once the window was used, a `problem` of this group counts toward doctor's verdict and its exit
code. Tests first, beside `test/cli/commands/doctor-window.test.ts`: the lines on a fake Mac
platform, word for word; with a used window and everything in order the verdict is `no problems`;
on WSL with `window.browser` set, the program checked is that one, found and not found; its
existing cases unchanged. Done when they pass.

**Task 6: the documents.** `docs/install.md` (the window on a Mac: `skydeck window` and Chrome,
`window.browser`, the table of the `window` keys, Cmd+click on a link, and that a Mac that sleeps
stops every session until it wakes: keeping it awake, with `caffeinate` or its settings, is the
user's), `docs/design-step-2.md` (5.3, 5.4, 9.6, 12.13, 16.3, 16.4), `README.md` ("What you need"),
`AGENTS.md` part 1 (step 1 and step 6 say that the window needs Edge and WSL: on a Mac it needs
Google Chrome; keep the file's length), `docs/quick-start.md` (it says that every command runs
inside WSL, asks for Edge, and tells of "an Edge window" and of keeping WSL running: a Mac's words
beside each), and one note in `docs/news/` (part 3). Done when each says what is true at the end of
M2b.

M2b is done when every test of the stage passes on the Mac and on Linux, no "until M2b" skip is
left, and the hands-on items for the window are written down for part 9.

### M3: restore after a restart, and the remaining facts

Goal: after the Mac restarts, skydeck offers to bring back the sessions that were open, each with
its flags where they could be read; memory, tty and port are known on a Mac as they are on Linux.

**Task 1: restore after a restart.** A restart gives a new boot id (EXPECTED), so the restore offer
(`restorePlan` in `src/sessions/restore.ts`, `bannerPayload` in `src/window/view/banner.ts`) works
once M1 does. Prove it with tests (two boot ids through the Mac `Proc`, a lower-case boot id that
every reader accepts: `BOOT_ID` in `src/window/protocol.ts`, `src/window/view/banner.ts`,
`src/sessions/restore-order.ts` and `web/app.js`). After a logout without a restart the boot id
stays, so no offer comes: write that into `docs/install.md` as a known limit (decision 6.7); do not
build anything for it. Done when the tests pass on Linux (a fake Mac platform) and on the Mac.

**Task 2: exact arguments** (decision 6.3). Read a process's arguments through `sysctl`
`KERN_PROCARGS2` (python3 and `ctypes`; Node has no `sysctl`; the python3 found on `PATH`, as the
keepers use it, which the probe showed is a real one). Prove that it is exact before you store
anything, and without Claude Code: a test starts a stand-in program with awkward arguments (spaces,
quotes, an empty one, a newline, non-ASCII, `=`), reads them back this way and compares them byte
for byte; no scripted run of Claude Code is made for it. Only if that is exact: `Proc.cmdline` on a
Mac returns them as `/proc/<pid>/cmdline` would (each argument followed by a zero byte), and
`reconcile` (`src/sessions/reconcile.ts`) stores the launch command as on Linux; a python3 run per
call costs time, so `reconcile` asks once per process (its pid and start). Otherwise `cmdline` stays
null, and the report says so. Whether Claude Code changes what its own process shows (EXPECTED: not)
is seen in part 9, step 2. With the arguments, `reconcile` also tells a copy of a session from its
original, for a process that still runs (`docs/design.md` 5.3 "Copies"): test it with a made-up
`cmdline` through the Mac `Proc`, and take M1's known limit about copies out of the guide and the
status file only if that test passes on the Mac. The hook still writes no `argv_b64` on a Mac, so a
copy whose process ended before a reconcile saw it stays a session of its own: the limit that is
left. Done when the tests pass on the Mac (they need a Mac).

**Task 3: memory, tty, port.** In the Mac `Proc`: `memAvailableMb` from `vm_stat` (free, inactive,
speculative and purgeable pages times the page size its first line names; the probe showed the
form); `fdTarget(pid, 0)` as `/dev/<tty>` from `ps -o tty=`; `tcpListening(port)` from `lsof -nP
-iTCP:<port> -sTCP:LISTEN`. Each null when its program fails. `uptimeCs()` stays null (decision
6.1). Tests first with recorded answers (Linux) and real ones (Mac). Done when both pass and
doctor's port line on a Mac is no longer `info`.

**Task 4: fixtures and the guide.** A Mac live-session file and a Mac spool file in
`test/fixtures/claude/` (made-up values in the forms of "Facts found on a Mac"); `docs/install.md`
gets a part for the Mac (install and the developer tools, PATH, the window in Chrome, restore after
a restart, and the known limits: the logout, no keep-alive and a Mac that sleeps, the order of one
process's events, copies of sessions, a session's shell and `PATH`); `docs/quick-start.md` ("After
a restart of the PC or of WSL") and `AGENTS.md` part 1 say what is true of a Mac now; the hands-on
list of part 9 goes into `docs/manual-checks.md` as Mac items; one note in `docs/news/` (part 3).
Done when existing fixture tests read the new fixtures as the Mac forms, and the guide's Mac part
names nothing this port did not build.

M3 is done when no "port: until" skip is left anywhere and the tests of its tasks pass on the Mac;
what only a person can see (the restore offer after a real restart) is part 9's.

## 6. Decisions already made

The maintainer made these, so that you do not stop for them. If a fact found on the Mac contradicts
one: stop THAT task, write it into the status file, go on with what does not depend on it.

- **6.1 Process identity.** A process's identity on a Mac is its start in whole seconds since 1970.
  skydeck's OWN readings (Node, the hook, the keeper) always take the text of `ps -o lstart=` under
  `LC_ALL=C TZ=UTC`: the hook writes that text, the keeper gives the same number. The text in Claude
  Code's live-session file is parsed in the form step 0 finds: UTC expected; if it is the Mac's
  local time, it is parsed as local time, and the one hour a year that comes twice when the clocks
  go back is written into the guide as a known limit; where both forms match (a zone at UTC now),
  `'utc'` is taken, the expectation that comes from reading Claude Code's program on Linux (EXPECTED
  on a Mac), and the form is UNSETTLED until part 9 step 2. Both forms are read in ONE function in
  TypeScript, tested on Linux. First the Mac's facts are shaped like the Linux ones the code already
  reads (no wide refactor); a cleaner interface is a later, separate change. M1's gate is that
  skydeck's reading of a running session's start equals the live file's, not one line of the probe.
  Reason: Claude Code itself writes this text (EXPECTED), so it is what all sides can agree on;
  seconds fit the existing integer column, and the code only compares starts for equality and order.
  The machine's uptime, which on Linux orders the events of one process (`docs/design.md` 5.3
  "Order"), is not read on a Mac: `Proc.uptimeCs()` returns null there and the hook writes an empty
  `uptime`, without a word on stderr. One process's events are then ordered by their time alone, as
  on Linux before the uptime was recorded: a known limit, written into the guide (a wall clock that
  steps back between two events that follow each other closely can put them in the wrong order).
  Reason: a Mac has no `/proc/uptime`, an uptime on one side only would order nothing, and two
  different clocks on the two sides would order wrongly. The probe writes down what `perl` and
  Node.js can read of such a clock, for a later change; this port builds nothing on it. Whoever
  builds on it later must know that a Mac has two: `CLOCK_MONOTONIC` counts on while the Mac
  sleeps and `CLOCK_UPTIME_RAW` stops (KNOWN, documented), and that the probe's `yes` shows two
  readings that agreed at one moment, not one clock.
- **6.2 Boot identity** is `kern.bootsessionuuid`, in lower case. Reason: every boot-id check in the
  code and the page expects a lower-case UUID.
- **6.3 Launch flags.** None read from a running process on a Mac in M1: `skydeck show` prints
  `launch: unknown` and resume starts `claude --resume <id>` without flags, as on Linux when the
  arguments could not be read. In M3 the exact arguments through python3 and `sysctl`, if that
  proves exact; else they stay unknown. Never a lossy guess stored as if exact (`ps -o args=` joins
  arguments with spaces). Reason: resume and restore replay what is stored. One more thing rests on
  the arguments: a copy of a session that Claude Code's background feature makes (agent view,
  `/bg`) is told from its original by them (`docs/design.md` 5.3 "Copies"). On a Mac such a copy
  shows as a session of its own, not as a copy: a known limit of M1, in the guide and the status
  file, until M3 task 2 gives the exact arguments.
- **6.4 The browser** is Google Chrome at its default place; a new key `window.browser` (an absolute
  path to a Chromium-family browser) is valid everywhere; `window.edge` keeps working on WSL exactly
  as today, and on WSL a set `window.browser` is the program in `window.edge`'s place (a
  Chromium-family browser of the Windows side) for everything that reads it: the window's start,
  links with `window.links: "edge"`, doctor's check. One function answers which program that is,
  and a line that advises setting one of the keys names both; both set in one file is an error
  that names both. The profile folder on a Mac is skydeck's own, under its state folder. The
  settings screen is part of this (M2b task 2): it shows the new key, and on a Mac nothing that is
  WSL's (no "Keep WSL running", no "Open links in: Edge"). Reason: one key for every system, and the
  user's own Chrome profile is never touched.
- **6.5 Keys.** The window keeps its Ctrl+Shift keys on a Mac; copy and paste follow the browser
  (Cmd+C, Cmd+V); Option stays a typing key. No remapping in this port, with ONE exception: a link
  in the window's terminal opens with Cmd+click on a Mac (M2b task 4), because Ctrl+click is the
  system's secondary click there (KNOWN) and a link that cannot be opened is no link. What else a
  Mac user misses (e.g. Ctrl+V) goes into the report. Reason: key choices need a Mac user's hands.
- **6.6 No keep-alive on a Mac** (`doctor` says none is needed). Links open with `/usr/bin/open`.
  Reason: nothing ends a Mac's processes by itself, as WSL does. The truth beside it, which doctor
  and the guide say too: a Mac that sleeps stops every process until it wakes, so sessions are not
  ended but stand still, and work left running does not go on. Keeping the Mac awake is the user's
  (`caffeinate`, or the system's settings); skydeck builds nothing for it.
- **6.7 Restore** after a restart of the Mac is in; restore after a logout without a restart is a
  known limit, written into the guide, not built. Reason: the boot id changes with a restart only.
- **6.8 Folders** stay the XDG ones (`~/.local/share`, `~/.local/state`, `~/.config`, `~/.cache`).
  Reason: one rule on every system.
- **6.9 Apple's developer tools are required** on a Mac: skydeck uses their `git` and `python3`.
  The guide says so, `doctor` names their absence, and skydeck never starts `/usr/bin/git` or
  `/usr/bin/python3` where they are only the stubs that open the install window: not for a
  command, not for the window's server, not for its check for a newer skydeck (M1 task 7, M2a task
  3). Reason: a window that appears unasked, every hour, on the screen of someone who never asked
  for a developer tool is worse than a line of doctor that says what is missing.
- **6.10 The two shells.** A session's shell (Ctrl+Shift+S in the window) and the fresh login
  shell doctor starts inside the window are the account's login shell, started as a login shell, on
  a Mac as on Linux (`loginShell` of the platform, which Node.js reads from the account: EXPECTED to
  be zsh; the probe says). Nothing is built for a Mac. A known limit for the guide: a login zsh on
  a Mac runs `/etc/zprofile`, whose `path_helper` puts the system's folders first on `PATH` again
  (EXPECTED; part 9 step 4 shows it), so `node` or `python3` in a session's shell can be another
  one than in the session beside it. Reason: the shell's startup files are the user's.
- **6.11 The page takes the system from the server**: one field of the first message the server
  sends (M2a task 6). The page never finds it out by itself, and decides nothing by it but its
  words, the terminal's fonts and the one key of 6.5. Reason: the rules stay on the server, where
  they are tested with a fake platform.
- **6.12 A Mac terminal's own variables** (`TERM_SESSION_ID` always; `ITERM_PROFILE`,
  `__CFBundleIdentifier` and `LaunchInstanceID` where the probe shows them) are dropped from every
  session's and every shell's environment and left out of the environment comparison, on every
  system, in the two lists that an existing test ties together (M2a task 5). Reason: on Linux and
  WSL these names do not exist, and one list is what that test holds. A name that does exist on
  Linux (`GHOSTTY_*`, `COLORFGBG`, `LC_TERMINAL`, `LC_TERMINAL_VERSION`) is left as it is: a
  question for the report.
- **6.13 The macOS jobs in the checks** run on every pull request, in three shards each, with a
  limit of 20 minutes on the test step and one on the job, and the same pinned actions as the
  other jobs (M1 task 9, M2a task 7). Reason: a port that is checked only when someone remembers
  to start a run is broken by the first change that forgets a Mac.

## 7. How to work for many hours

- **Branches.** One per stage in your fork, each from the one before: `mac-m1` from `origin/main`,
  `mac-m2a` from `mac-m1`, `mac-m2b` from `mac-m2a`, `mac-m3` from `mac-m2b`. Fork once, right after
  the answers of 2.2 while your human is there: `gh repo fork --remote --remote-name fork` (adds the
  remote `fork`, keeps `origin`; with a fork that already exists, it adds the remote). Push with
  `git push -u fork <branch>`. Work in this clone and switch branches (`git switch`).
- **Checks on the fork first.** The workflow (`.github/workflows/ci.yml`) runs on `pull_request`, on
  a push to `main`, and when started by hand (`workflow_dispatch`); a push to a stage branch of the
  fork starts nothing by itself. So, once your human has switched Actions on for the fork (2.2,
  question 2), start it by hand on the branch you pushed, and read it before you open or update the
  pull request:

  ```sh
  upstream=$(git remote get-url origin | sed -E 's#^(https://github\.com/|git@github\.com:)##; s#\.git$##')
  fork="$(gh api user --jq .login)/${upstream#*/}"
  gh workflow run ci.yml --repo "$fork" --ref <branch>
  gh run list --repo "$fork" --workflow ci.yml --branch <branch> --limit 1 --json databaseId,status,conclusion
  perl -e 'alarm 570; exec @ARGV or exit 127' gh run watch <id> --repo "$fork" --exit-status
  gh run view <id> --repo "$fork" --log-failed
  ```

  The run appears a few seconds after `gh workflow run`: list again until the newest one for the
  branch is the one you started. A run started by hand runs every job, the oldest Node version's too
  (the workflow's comments say why). Watch again while it runs; fix what it shows, push, and start
  it again; open the pull request only when it is green (Linux, and macOS once M1 task 9 is done).
  If the fork's Actions cannot be switched on (a no to question 2, or `gh workflow run` refuses),
  open the pull requests without it and say so in each.
- **Pull requests.** One per stage against `main`, opened when the stage is done, with its body in
  the scratch folder (`body="$(git rev-parse --show-toplevel)/.mac-port-scratch/pr-body.md"`):

  ```sh
  upstream=$(git remote get-url origin | sed -E 's#^(https://github\.com/|git@github\.com:)##; s#\.git$##')
  login=$(gh api user --jq .login)
  gh pr create --repo "$upstream" --base main --head "$login:<branch>" --title "macOS: <stage goal>" --body-file "$body"
  ```

  To change a pull request's body later, write the file and run `gh api -X PATCH
  repos/<owner>/<name>/pulls/<n> -F body=@"$body"` (`gh pr edit` can fail on this repository). Each
  command of yours starts a fresh shell: set `upstream`, `login` and `body` in the same command that
  uses them. Keep "allow edits by maintainers" on (the default). A stacked one says in its first
  line which pull request it sits on, and that its diff holds that one's commits until that one is
  merged. The body says: what the stage does, in a user's words; the note it adds in `docs/news/`;
  the tests added; the skips added and removed; the suite's commands and counts on the Mac (part
  8); what the review found and what you changed; the known limits; what is left. The status file
  is in no pull request, so whatever of it the maintainer needs is in the body.
- **Never wait for the maintainer.** When a stage's pull request is open, go on with the next stage
  on top. When you push a fix to an earlier stage's branch, merge that branch into every later stage
  branch at once (`git merge`, never a rebase), so that they stay identical where they overlap. When
  a pull request has been merged (squashed) into `main`, `git fetch origin` and merge `origin/main`
  into the next stage's branch; take `main`'s side wherever the content is the same. Every merge of
  a newer `origin/main` into a stage branch brings other people's tests with it: take the base of
  part 8 again for that commit of `origin/main` (part 8, "The base") before you compare counts.
- **Small commits**, each with a message that says what changed and why, in plain words.
- **The status file** is `.mac-port-scratch/status.md`, in the scratch folder at the clone's root,
  which git ignores (part 3): one file for the whole port, never committed, in no pull request, the
  same whatever branch is checked out. Make it as soon as `mac-m1` exists. It holds: the answers to
  the five questions of 2.2; "fact run: started", written BEFORE that run (part 4.2), and its
  outcome after; the stage and task you are on; what is done; the skips table (M1 task 1); the known
  limits (6.1, 6.3, 6.6, 6.7, 6.10); facts and decisions put in doubt; the pull requests and
  branches; the base of part 8 (the commit of `origin/main`, the run, the counts); the last full run
  on the Mac (commands, counts, time); the hands-on results. Update it after every task. After a
  context loss or in a new session: read this plan's parts 3 and 10, then the status file, and go on
  from there.
- **A second, fresh agent reviews each stage** before its pull request (a sub-agent with a clean
  context). Give it: this plan's parts 3, 5 (the stage) and 6, the diff (`git diff <base
  branch>...HEAD`), and the suite's counts; tell it to change nothing, run no full suite and report
  back. It must check: every task's "done" of the stage, test first; that Linux and WSL run exactly
  the code they ran before (each new branch is taken only on a Mac, and no existing test file was
  changed beyond the four exceptions of part 3); every skip and its reason; the stage's note in
  `docs/news/` and its documents; the hard rules; public words. If it runs a test, then only files
  it names, in the form part 3 gives. Fix every real finding, then run part 8 again.

## 8. Before every pull request and every push to it

Run the whole suite on the Mac, from the clone, on the branch you are about to push:

```sh
npm ci
npm run format:check
npm run typecheck
TMPDIR=/tmp npm test
npx playwright install chromium
TMPDIR=/tmp npm run test:page
```

Everything must be green or skipped with a named reason; fix what fails first (a case that fails
once under load is run alone again, its file named in the form part 3 gives, and counts as passing
only if it passes then; name it in the pull request). If `shellcheck` is on PATH, run it on every
shell file you changed; else CI's lint job does. The pull request says the commands and the counts
(tests, passed, skipped). A full `npm test` can take longer than one command of yours may run: run
it in the background and wait for its end, or in shards that each end in time (`TMPDIR=/tmp
NODE_OPTIONS=--test-shard=1/6 npm test`, then 2/6 to 6/6: together they are the whole suite, as in
CI). Then push the branch to the fork and read the fork's own run there (part 7, "Checks on the fork
first") before you open or update the pull request. On Linux the number of tests run and skipped
must be that of the base plus your new tests (yours skipped there only with "needs a Mac"): that is
the proof that no `onMac` skip is ever taken on Linux.

**The base** is a run of the workflow on the fork, on exactly the commit of `origin/main` that your
branch holds (`git merge-base origin/main HEAD` names it). Push that commit to the fork as the
branch `mac-base` and start the workflow there:

```sh
upstream=$(git remote get-url origin | sed -E 's#^(https://github\.com/|git@github\.com:)##; s#\.git$##')
fork="$(gh api user --jq .login)/${upstream#*/}"
git push fork "$(git merge-base origin/main HEAD):refs/heads/mac-base"
gh workflow run ci.yml --repo "$fork" --ref mac-base
```

Read it as part 7 says, and write the commit, the run and its counts into the status file. Take it
the first time in 2.2 (the branch is `origin/main` itself then), and AGAIN each time you merge a
newer `origin/main` into a stage branch: the tests that came with that merge are the base's, not
yours. A newer `origin/main` only ever moves `mac-base` forward, so the push needs no force; if it
is refused, STOP and ask. With a no to question 2 there is no base: say so in each pull request.

In each run, add up the `ℹ tests` and the `ℹ skipped` lines of the Linux unit jobs of one Node
version and of the Linux page jobs, and hold the branch's sums against the base's:

```sh
gh run view <id> --repo "$fork" --log | grep -E 'ℹ (tests|skipped) [0-9]+'
```

The job's name is at the start of each line; leave the macOS jobs out, where the `onMac` skips are
taken. Fix whatever the checks show. After the pull request is open, read its checks too, bounded
(macOS has no `timeout`): `perl -e 'alarm 570; exec @ARGV or exit 127' gh pr checks <n> --repo
"$upstream" --watch` (with `upstream` set as in part 7), again while they run. A pull request from a
fork may wait for the maintainer's approval before its first run there: go on meanwhile.

## 9. The hands-on check, at the end (about twenty minutes)

When every stage you could do is done, prepare the check clone and tell your human that the hands-on
check is ready. skydeck is never installed from the clone you work in: install links the hook and
the command into the checkout it is run from, so a later `git switch` there would change the code
your human's real sessions run. So:

- Check read-only that skydeck is not installed already (`command -v skydeck`, `ls -l
  ~/.local/bin/skydeck`) and that `~/skydeck-mac-check` does not exist; if either is there, STOP and
  ask. Then count the hook entries Claude Code's settings already hold, as `AGENTS.md` part 1 step 2
  does (a count, never the file's text): `grep -c skydeck-hook
  "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"` prints 0, or says that there is no such
  file. A count above 0 with no skydeck installed means entries left by another install (settings
  carried over from another machine, for one): tell your human, and that install will show the
  older entry and ask `Replace it? [y/N]`; they decide.
- Make the check clone, a second clone (not a worktree of this one) at the newest stage branch: `git
  clone https://github.com/<login>/<name>.git ~/skydeck-mac-check`, then `git -C ~/skydeck-mac-check
  switch <newest stage branch>`. After your human has installed from it, never change it (part 3).
- A fault a step finds is fixed on the stage branch, with part 8 first, and pushed to the fork. Your
  human then updates the check clone when they choose, with `skydeck update` in a terminal of their
  own or with "Update now" in the window (part 3; not with a `git pull`), and the step is done
  again.

Your human does each step in a terminal of their own (not inside Claude Code); you say the step,
they tell you what they see, and you write each result into the status file of the clone you work in
(as plain words and yes/no, part 3).

1. `cd ~/skydeck-mac-check && bin/skydeck install` (they answer its questions; tell them first what
   each does, as `AGENTS.md` part 1 step 4 says, and `Replace it? [y/N]` if the count above was not
   0: a yes puts skydeck's entry in the older one's place). In a new terminal, `skydeck` must be
   found; if not, they add `export PATH="$HOME/.local/bin:$PATH"` to their `~/.zshrc` themselves.
   Then `skydeck doctor`: every line true on a Mac, no `problem` but those it explains.
2. In a scratch folder, `claude --verbose` (one flag, to be seen later): `skydeck ls` shows it
   `waiting`; a prompt makes it `working`; a permission question makes it `waiting` again, with what
   it waits for in `skydeck show`. This is M1's gate, seen for real: if it shows `running` instead,
   its live-session file was not trusted (skydeck's reading of the start differs from the file's):
   report it, as the failure it is. `skydeck show <its label or id prefix>` prints a line `holder:
   pid <n> since …` (without one, the hook got no `CLAUDE_PID` on this Mac: report it), and, if M3
   task 2 stores arguments, `launch:` names `--verbose`. If the form of `procStart` is UNSETTLED (M1
   task 3), one more session settles it: started as `TZ=Asia/Tokyo claude` in a scratch folder, it
   shows `waiting` or `working` when the form taken is right, and `running` when it is wrong: then
   report it and take the other form in the ONE place (`procStartOf`), on the stage branch.
3. `skydeck window`: a Chrome app window opens. At its first opening a tour of the window lies over
   the page and takes every key: they press Esc first (or "Skip the tour"); the keys below mean
   nothing before. The session of step 2 is in the list, but it runs in their own terminal and has
   no terminal in the window. For everything below they start one IN the window: Ctrl+Shift+N (the
   window's key for a new session), in a scratch folder; its terminal opens and Claude Code can be
   typed into. The window's title is `skydeck`, or `(1) skydeck` while a session needs them. The
   icon in the Dock: skydeck's or Chrome's (a Chrome started as an app window may show its own);
   write down which. They look at the terminal's text and tell you: the letters are an even
   fixed-width font; Claude Code's frame and box lines join; its symbols (`⏺ ⎿ ⏵`) take the
   program's colour and are not colour pictures; an emoji is. What looks wrong is the report's (the
   fonts are M2a task 6's). `skydeck window --print-url` opened in Chrome works too.
4. The session's shell: with the session selected, Ctrl+Shift+S opens a shell under its terminal.
   In it, `command -v node python3`, and the same in their own terminal: where the two differ, a
   login zsh has put the system's folders first on `PATH` (6.10); write down that it does, as yes
   or no. Then, still in that shell, `skydeck doctor`: there it starts their real login shell once
   and compares its environment with the server's copy. Its Window lines must not say that a fresh
   login shell "printed no environment" (if they do, `/usr/bin/env -0` does not do on this Mac
   what M2b task 5 expected: report it). Last, in a second tab of their terminal program, `skydeck
   window` once more: it finds its server running, and must not print a line that says "this
   terminal has … the window's server lacks or has with another value" and names `TERM_SESSION_ID`
   or another variable their terminal program sets for a tab (M2a task 5). If it names one, they
   tell you the name, never a value.
5. Keys: Ctrl+Shift with a letter (the window's keys), Ctrl+Tab, Cmd+C and Cmd+V in the terminal,
   Ctrl+V (it pastes text on WSL), Ctrl+Shift+V (it sends Claude Code a Ctrl+V, its image paste),
   an Option character of their layout. A link
   in the terminal: Cmd+click opens it in their default browser (6.5); Ctrl+click opens the
   system's menu or nothing. Cmd+W, Cmd+Q and Cmd+R are the browser's: what each does to the
   window, and that the sessions run on after it. Write down what does not work: that is the
   report's.
6. A notification: with the window in the background, a session finishes its turn. (macOS may ask to
   allow notifications for Chrome.)
7. Last, because it ends this session too: with two sessions started in the window (a second
   Ctrl+Shift+N), restart the Mac.
   Before they do, write "hands-on: step 7 next" into the status file. After the restart they start
   Claude Code in the clone you work in and say "read `docs/plans/mac-port.md` and go on"; you read
   the status file and ask them to run `skydeck window`: the restore offer appears, and restoring
   brings the sessions back.
8. Their choice: keep skydeck installed from the check clone (it stays as it is), or `skydeck
   uninstall` (then the check clone may be deleted). Later, once the port is merged, they clone the
   maintainer's repository (its `main`) and run `bin/skydeck install` there: install points the hook
   and the links at that clone and keeps skydeck's data; then the check clone may be deleted.

## 10. When to stop, and the final report

Stop and tell your human at once (then go on with what does not depend on it, if anything):

- anything you are about to do would break a rule of part 3;
- a fact found on the Mac makes a stage impossible, or contradicts a decision of part 6. The one to
  watch: if neither the UTC nor the local-time `procStart equals ps lstart` line of the probe says
  YES (for instance only the line in the Mac's own language does: Claude Code then writes names the
  one parser does not read), or `procStart` is digits, a number or missing on a Mac, skydeck cannot
  read a running session's start this way: stop M1's tasks 2 to 6 and all that needs them (M2a, M2b,
  M3), write it down, finish what does not (task 1, the texts of tasks 7 and 8, task 9); the
  maintainer decides. A YES in local time only is no stop, and both YES is no stop either: M1 task 3
  and 6.1 say how to read them;
- the suite is red on Linux (GitHub's checks) through the port's fault and you cannot fix it;
- a command asks for a password, a login or a `sudo`.

The final report (in this conversation, and as a comment on the last pull request, in public words):
the pull requests and what each does; what works on the Mac, and what does not; the skips left, with
their reasons; the hands-on results (or what stayed unchecked); what a Mac user misses (keys, words,
behaviour); the known limits as they stand at the end (the order of one process's events, copies
of sessions, a Mac that sleeps, a session's shell and `PATH`, the logout); the probe's uptime lines
and the terminal variables it did not see; the decisions of part 6 that the facts put in doubt;
anything the maintainer must decide.
