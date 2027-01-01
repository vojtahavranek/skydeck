# On a Mac, sessions come back after a restart, with their flags

After a restart of the Mac, `skydeck window` offers the sessions that were open, and
`skydeck restore` brings them back from a terminal. A session you started with flags is resumed with
the same ones, once skydeck has seen it running, and a copy that Claude Code made of a session is
shown as one.

`skydeck doctor` now says on a Mac whether another program holds the window's port. A logout is not
a restart: resume those sessions from the list.
