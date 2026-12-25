// What `skydeck new --window` tells a Claude Code session that started another one (S2 11.4): the
// next step, in the words of Claude Code's own tools. Claude Code carries the messages between
// sessions; skydeck never sees them. Constant texts: nothing of a session is put into them.

/** After `ready`. */
export const HINT_READY =
  'Send it its task with SendMessage, to the label above, and ask for a notice when it is idle. Ask it to report to you as its last step. Then end your turn; do not poll.';

/** After `started, not ready: …`. */
export const HINT_NOT_READY =
  'Look again with skydeck ls. If it still needs its user, ask your user to answer it there and to tell you when it is done.';
