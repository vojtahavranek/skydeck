import type { Ns, UptimeCs } from '../platform/types.ts';

/**
 * `scripted`: a scripted run (`claude -p`, an SDK run) started on a session skydeck already knew
 * (design 5.3). It says only that its process holds the session while it is alive.
 * `scripted-end`: that process ended its holding (it cleared or switched); it holds nothing more.
 */
export type EventKind = 'start' | 'end' | 'observed' | 'scripted' | 'scripted-end';
export type StartDetail = 'startup' | 'resume' | 'clear' | 'compact' | 'fork' | 'unknown';
export type EndDetail = 'clear' | 'switch' | 'exit' | 'other';
/**
 * F30: the `raw_detail` of the `end` event (detail `exit`, no spool file) the window's server
 * records once the program of a session the user ended in the window has exited: that process's
 * holding of the session ended by the user's own exit, whatever end Claude Code's hook sends for
 * it, before or after (design 6.1).
 */
export const ENDED_IN_WINDOW = 'skydeck-window';

export interface EventRow {
  id: number;
  spoolName: string | null; // null for observed events
  timeNs: Ns;
  kind: EventKind;
  detail: StartDetail | EndDetail | ''; // '' for observed and scripted
  rawDetail: string | null; // source / reason as received
  sessionId: string;
  bootId: string;
  pid: number; // 0 when the hook had no CLAUDE_PID (D7)
  procStart: number | null;
  cwd: string | null;
  argv: string[] | null; // start and observed only; stored as a JSON array
  name: string | null;
  payload: string | null; // hook input as received (start/end only)
  /**
   * #207: the machine's uptime when the event was stamped (the hook's read of /proc/uptime, the
   * server's for its own events); absent when there was none (an older hook, an unreadable file).
   * Orders the events of one process (design 5.3 "Order"); never shown.
   */
  uptimeCs?: UptimeCs;
}
export type NewEvent = Omit<EventRow, 'id'>;

/**
 * Where an event lies in the order of its process's events (design 5.3 "Order", #207): its time
 * and, when it has one, its uptime.
 */
export interface ProcessPlace {
  timeNs: Ns;
  uptimeCs?: UptimeCs;
}

/**
 * `clear`, `switch`, `fork`: one process moved from one session to another (design 5.3 "Links").
 * `copy` (follow-up F33): a process started with `--fork-session --resume <id>` holds, as its first
 * session, a copy of <id>. The column has no CHECK: a new kind needs no migration, and a skydeck
 * from before it derives no mark from such a row.
 */
export type LinkKind = 'clear' | 'switch' | 'fork' | 'copy';
export interface LinkRow {
  eventId: number;
  fromSession: string;
  toSession: string;
  kind: LinkKind;
  timeNs: Ns;
}

export interface SessionMeta {
  sessionId: string;
  label: string | null;
  group: string | null; // column group_name
  note: string | null;
  doneAtNs: Ns | null;
  /** F18: the ticket's address (column ticket_url, migration 3), null for none. */
  ticket: string | null;
  /**
   * F44: when the user parked the session (column parked_at_ns, migration 5), null for none. The
   * stored time only: whether the session is parked now is derived (design 7.1).
   */
  parkedAtNs: Ns | null;
  createdNs: Ns;
  updatedNs: Ns;
}
/** A field that is present is set (null clears it); a field that is absent is left unchanged. */
export interface MetaPatch {
  label?: string | null;
  group?: string | null;
  note?: string | null;
  doneAtNs?: Ns | null;
  ticket?: string | null;
  parkedAtNs?: Ns | null;
}

export interface TranscriptRow {
  path: string;
  sessionId: string;
  sizeRead: number;
  fileSize: number;
  mtimeNs: Ns;
  firstCwd: string | null;
  entrypoint: string | null;
  aiTitle: string | null;
  customTitle: string | null;
  firstRecordNs: Ns | null;
  lastRecordNs: Ns | null;
  lastUserNs: Ns | null;
  lastTurnRole: 'user' | 'assistant' | null; // column last_turn_role
  missingSinceNs: Ns | null;
}

export type PrState = 'open' | 'draft' | 'merged' | 'closed';
/** F32: the last three are what GitHub needs beside its decision (design 7.3); a row read before has none of them. */
export type PrReview =
  | 'approved'
  | 'changes-requested'
  | 'review-required'
  | 'unresolved-comments'
  | 'blocked'
  | 'not-required';
/** F32 (ruled): `not-reported` is a check the rules require that has not reported while the rollup says neither failing nor pending. */
export type PrChecks = 'passing' | 'failing' | 'pending' | 'not-reported';

export interface PrRow {
  url: string;
  owner: string;
  repo: string;
  number: number;
  title: string | null;
  state: PrState | null; // null until the first successful fetch
  review: PrReview | null;
  checks: PrChecks | null;
  okAtNs: Ns | null;
  triedAtNs: Ns | null;
  error: string | null; // error of the last attempt; null after a success
}

/** Result of one fetch attempt for one pull request. */
export type PrFetchResult =
  | {
      ok: true;
      atNs: Ns;
      title: string;
      state: PrState;
      review: PrReview | null;
      checks: PrChecks | null;
    }
  | { ok: false; atNs: Ns; error: string };

/** F19 (T3): the six categories a ticket's status can have; each is drawn in a pull request's tint. */
export const TICKET_CATEGORIES = ['todo', 'doing', 'review', 'blocked', 'done', 'closed'] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

/** F19 (T5; S2 10.2): the cached status of a ticket's address (table ticket_status, migration 4). */
export interface TicketStatusRow {
  url: string;
  status: string | null; // null until a read succeeded
  category: TicketCategory | null; // null for none, or one this skydeck does not know
  okAtNs: Ns | null;
  triedAtNs: Ns;
  error: string | null; // the failure of the last attempt; null after a success
}

/** F19: the result of one attempt to read a ticket's status. */
export type TicketStatusResult =
  | { ok: true; atNs: Ns; status: string; category: TicketCategory | null }
  | { ok: false; atNs: Ns; error: string };

export type PrOrigin = 'auto' | 'manual';
export interface SessionPrRow {
  sessionId: string;
  url: string;
  origin: PrOrigin;
  firstSeenNs: Ns;
  detachedAtNs: Ns | null;
}

/** S2 10.2: one row of `attention`. */
export interface AttentionRow {
  sessionId: string;
  turnEndedSeq: number | null;
  turnEndedNs: Ns | null;
  seenSeq: number | null;
  windowEndSeq: number | null;
  windowEndNs: Ns | null;
  /** Migration 7: the latest time the user marked the session unread (S2 12.4), its order and its
   *  time; null for none (also once a done session's mark was cleared). */
  unreadSeq: number | null;
  unreadNs: Ns | null;
}
/** One session's part of a write (B3): at least one observation. */
export interface AttentionWrite {
  sessionId: string;
  /** A turn end: turn_ended_seq = the next value, turn_ended_ns = this. */
  turnEndedNs?: Ns;
  /** A window end judged ended-unexpectedly (B10): window_end_seq = the next value, window_end_ns = this. */
  windowEndNs?: Ns;
  /** The user marked the session unread (S2 12.4): unread_seq = the next value, unread_ns = this. */
  unreadNs?: Ns;
  /** A done session's mark goes (S2 12.4): unread_seq and unread_ns NULL; takes no value. Not
   *  with `unreadNs`. */
  unreadCleared?: true;
  /** seen_seq = the next value, after this write's other values for the session. */
  seen?: true;
}

/** Every key the kv table holds. */
export type KvKey =
  | 'schema_version' // decimal: how many migrations ran ("2")
  | 'dropped_scripted' // decimal count of scripted-run events dropped at ingest
  | 'settings_hash' // sha256 hex of settings.json as install left it
  | 'settings_backup' // absolute path of the backup, or "none" when there was no settings file
  | 'first_scan_done' // "1" after the first complete transcript scan
  | 'first_run_offered' // "1" after install made the first-run offer (D20)
  | 'doctor_probe' // written by doctor to prove the database is writable
  // What the last ingest / reconcile / scan skipped and why: a JSON array of one-line strings,
  // absent when it skipped nothing. Written by refresh (task 8) for doctor; holds no message text.
  | 'ingest_problems'
  | 'reconcile_problems'
  | 'scan_problems'
  // The window (S2 10.2):
  | 'window_secret' // the secret (S2 15.2): 32 random bytes, base64url
  | 'window_server' // the lock of the one server (S2 5.2)
  | 'window_runtime_dir' // the runtime directory the server uses (S2 4.2)
  | 'window_alarm' // when a used launch token was presented a second time (S2 8.2.2)
  | 'window_launching' // the lock of the one command that starts Edge (S2 5.1)
  | 'attention_seq' // S2 10.2's counter, decimal
  | 'window_restore_dismissed' // the earlier boot whose restore offer the user dismissed (S2 12.7, plan C9)
  | 'window_pages_open' // "1" while the server has pages connected (plan C20)
  | 'window_favourites' // the new form's favourite flags: a JSON array of texts (S2 12.6, F15)
  | 'window_update_check' // F38: the last look for a newer skydeck, of one checkout (S2 10.2, 16.5)
  | 'window_update_run' // F38: the one update started from a window, and its outcome (S2 16.5)
  | 'window_slots' // slots moved by hand: a JSON object, terminal id → slot 1–9 (S2 7.6, F37)
  // Issue #234 (S2 5.2): the newest modification time of a startup file whose hint the user
  // dismissed, decimal ns.
  | 'window_env_hint_dismissed'
  // Issue #235 (S2 5.1, 10.2): what skydeck window said last about the variables its server's copy
  // of the environment lacks: JSON { server: <server id>, names: [<name>, …] }; names only.
  | 'window_env_diff_said'
  // F44 (S2 7.6): the terminals whose slot the server withholds (their sessions are parked): a JSON
  // array of terminal ids.
  | 'window_slots_withheld'
  // The order of Open the sessions last had in the window, per boot (the newest two): a restore's
  // order (design 7.8, F37, F42). A JSON array of { bootId, order: [<session id>, …] }; F37 wrote
  // { bootId, sessions: { <session id>: <slot> } }, still read by slot.
  | 'window_restore_order'
  // Open's kept order (S2 12.1, F42): a JSON array of session ids, absent until the first move;
  // written at a move and at every refresh once it exists, with the places held for a process's
  // next session after `/clear`.
  | 'window_open_order'
  // Which session started which (S2 10.2, 11.4): a JSON array of { child, leader, term }, two session
  // ids and the leader's terminal, oldest first, the newest 200.
  | 'window_led_sessions'
  // F40 (S2 10.2): the carry over after `/clear`. The server's clock at its first start with F40,
  // decimal ns, written once (a `clear` link older than it, less 5 s, makes no offer); the answer
  // to one new session's offer, `carried` or `dismissed`; the ticks of the last carry over, a
  // JSON object of booleans.
  | 'window_carry_over_since'
  | `window_carry_over:${string}`
  | 'window_carry_over_ticks'
  // The panels turned on and where the fetched ones came from (S2 10.2): a JSON object by name.
  | 'panels'
  // A resume lock (design 7.6, D16): the decimal time in ns it was taken, then `:<id>` of the
  // session's latest event at that moment (0 when it had none; a bare time is a lock an earlier
  // version wrote); one per session id.
  | `resume_lock:${string}`;
