# Watch a session that runs in tmux

A session that runs in another terminal now has `Watch (read-only)` on its card. When that terminal
is a tmux pane, the window shows it as it is: nothing you type there reaches the session, and your
own tmux stays on the window it shows. That window keeps its size while you are attached to its tmux
session; when nobody is, it takes the watch's size and keeps it until you attach again. `Stop` on the
bar ends the watch; it also ends by itself when the session ends. It needs tmux 3.2 or newer.
