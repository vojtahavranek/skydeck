# Settings offers the Start menu shortcut

After you install skydeck as an app in Settings, the same row goes on with `Add shortcut`. One click
puts skydeck into the Windows Start menu, and the row says how to pin it to the taskbar. That shortcut
also starts WSL and skydeck's server when they are off, which the icon Edge offers to pin cannot do:
say no to Edge's.

Nothing is added unless you click. `skydeck window --shortcut` does the same from a terminal, and
`skydeck window --remove-shortcut` takes it away.
