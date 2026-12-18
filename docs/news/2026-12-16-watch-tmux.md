# Watch a session that runs in tmux

A session that runs in another terminal now has `Watch (read-only)` on its card. When that terminal
is a tmux pane, the window shows it as it is: nothing you type there reaches the session, and your
tmux window keeps its size and its current window. `Stop` on the bar ends the watch; it also ends
by itself when the session ends. It needs tmux 3.2 or newer.
