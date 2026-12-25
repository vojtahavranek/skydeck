# A session can start and lead other sessions

Ask a session in the window to start up to 4 others with `skydeck new --window --label <name>` and to
send each its task as a message. It is told when each one is ready, and `skydeck ls` shows `input
needed` on one that waits for an answer. A new session that has not started properly after 20 seconds,
for example because it asks you to trust its folder, now needs you in the list. Inside Claude Code,
`skydeck new` works only for a session of the window, and `skydeck resume` takes no flags. The guide
is `docs/lead-sessions.md`.
