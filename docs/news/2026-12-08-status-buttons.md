# Status buttons in the title bar

config.json can name programs that watch something, such as SSH tunnels:
`"buttons": [{ "name": "Tunnels", "command": ["/home/me/bin/skydeck-tunnels"], "every": 30 }]`.
skydeck runs `<command> status` every `every` seconds and draws a button with the colour and label
it prints. A click shows its lines and actions; an action runs `<command> action <id>`. The program
prints one JSON line: `label`, `color`, `lines`, `actions` and an optional `notify`. skydeck knows
nothing about what it watches. Read at the window server's start.
