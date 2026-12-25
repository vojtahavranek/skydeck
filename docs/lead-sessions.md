# A session that leads other sessions

A Claude Code session in the skydeck window can start other sessions there, give each its work, hear
back from them and see which one is stuck. You see the same sessions in the window's list, and you can
open and answer any of them. Claude Code carries the messages between them; skydeck starts the
sessions and shows them; it does not read or keep what they write to each other.

## Ask for it

Start the leader in the window with a label (Ctrl+Shift+N): its label is the name the others report
to. Then type, with your own words in it:

```text
Start two sessions in the skydeck window, one for the API tests, one for the docs. For each run
`skydeck new --window --label <name> --group <one group for all>` in its folder and wait for `ready`.
Then send each its task as a message, and ask it to report to you as its last step. A child stops at
a commit or a file; you do the push and the pull request. Questions about the work come to you in a
message.
```

A shared group puts them together in the list. You need no click for a start, though auto mode's own
check can deny a start or a message; the leader then tells you.

## What the leader sees

| It runs | It gets |
|---|---|
| `skydeck new --window --label api` | `started <id> api`, then `ready`; or `started, not ready: …` when the session has not reported within about 20 seconds; it may be asking you to trust the folder |
| `skydeck ls` | `input needed` on a session that stands at a question or a permission prompt, `starting` and then `needs you: not ready` on one that has not reported |
| `skydeck ls --json` | `asks` (true, false, or null when unknown) and `starting` (`"starting"`, `"not-ready"` or null) |

A new session in a folder that is not trusted yet waits until you answer. With `--worktree` in such a
folder `claude` ends with an error instead: start `claude` there once yourself.

## What you do

- **Answer questions in the child's own terminal**, approvals above all: an approval that the leader
  passes on may not count in the child. The window marks the child as needing you.
- **Do not let the leader do what was blocked in a child.** A push that you planned for the leader is
  fine; one that a child was denied is your decision.
- **End a child when its work is done** (`Done` in its header offers it). The leader cannot, and a finished child
  counts against the 4 until it is ended.
- **Ending the leader leaves its children running.** End them yourself.
- Finished sessions notify while no skydeck window has the focus: expect several notifications for one
  round of work, the leader's own among them.

## The limits

- A session leads at most 4 running sessions, and a session it started cannot lead. Both hold after
  `/clear`, a restart and a restore.
- Each needs a label that no running session has, of at most 80 characters.
- No task on the command line: the leader sends it as a message, so that it never counts as your words.
- Only `--model`, `--effort`, `--worktree <name>`, `--permission-mode` (`plan`, `default`, `manual`,
  `dontAsk`) and `--disallowedTools` (each tool a word of its own: `Bash Edit`, not `Bash,Edit`) can be
  given after `--`. Flags that loosen permissions are refused.
- Nothing starts when less memory is free than `restoreMinFreeMb`.
- `skydeck resume` inside Claude Code takes no `--`: a session keeps the flags it was started with. A
  resume or a restore is not counted against the 4.

They hold for every `skydeck new` that Claude Code runs, your own `!skydeck new` too. What you start in
a terminal of your own or with the window's New is not limited.

**Where it does not work.**

- In a session outside the window `skydeck new` does not work at all: skydeck cannot tell who asks.
- In the terminal of an editor whose Claude Code extension sets `CLAUDECODE` it is refused too. Use
  another terminal.
- With Claude Code's sandbox on, on Linux and WSL, a command cannot reach the window's server.

## Good to know

- A child has your default permissions, so it can be freer than its leader.
- The limits prevent mistakes, not malice: a session with a shell can start `claude` itself.
- Every child is a full session and uses the quota like one.
- "Idle" means that a turn ended, not that background work ended.
- A leader that bypasses permission prompts has its messages held in each child until you accept them
  there; by default they are dropped after 5 minutes. Lead from a session that does not.

## When subagents are the better choice

A subagent runs inside one session, returns one result and is gone. Use subagents for short work that
needs nothing from you: a search, a review, a check. Lead sessions when the pieces take long, when you
want to look in, answer or steer each one, or when each should have a folder, a branch and a history of
its own, which you can resume later.
