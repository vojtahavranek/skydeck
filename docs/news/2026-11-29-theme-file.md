# The window's light or dark, in a file a status line can read

The window now writes whether it is light or dark into `~/.local/state/skydeck/theme`: the word
`light` or `dark`, and a newline. It follows the window you used last, when you change Mode or
Colour theme in Settings and when Windows changes while Mode is Auto, and keeps the last word while
no window is open. A status line or a script, which has no terminal to ask, can read it to pick
its colours. The guide has a short example.
