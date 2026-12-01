# Sessions in the window are told about skydeck doctor

A session that starts in a terminal of the window is now told, in one line of context, that its
environment is a copy taken when the window's server started, and that `skydeck doctor` says why a
command fails only there.

Run `skydeck install` once after this update and answer y to `Replace it? [y/N]`: it changes
skydeck's start hook entry so the line gets through. Until then sessions are told nothing. To turn
it off: `Tell sessions about skydeck doctor` in Settings.
