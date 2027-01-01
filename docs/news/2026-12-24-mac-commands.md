# The commands work on a Mac

`skydeck install` now works on a Mac, and with it the whole command line: `skydeck ls` shows which
session is working and which one waits, and labels, groups, notes, `resume` and `restore` work as on
Linux. A Mac needs Apple's developer tools: `xcode-select --install`.

The window does not work on a Mac yet. The flags a session was started with are not known there, so
it is resumed without them.
