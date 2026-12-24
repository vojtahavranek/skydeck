// The three steps every skydeck command except `hook` starts with (design 5.3).
import type { Deck } from './deck.ts';
import { ingestSpool } from './ingest.ts';
import type { IngestResult } from './ingest.ts';
import { reconcile } from './reconcile.ts';
import { sweepLocks } from './resume.ts';
import { scanTranscripts } from './scan.ts';
import type { ScanResult } from './scan.ts';

export interface RefreshResult {
  ingest: IngestResult;
  observed: number;
  scan: ScanResult;
}

/**
 * ingestSpool, reconcile, scanTranscripts — in this order (5.3) — and then sweepLocks (D16).
 * Never throws for one spool file, live process or transcript, whatever fails while it is read or
 * saved: that one is skipped and recorded in kv (`ingest_problems`, `reconcile_problems`,
 * `scan_problems`). A failure of the database itself (isDatabaseFailure) ends the command, and so
 * does a boot id that cannot be read for another reason than its absence (design 5.5).
 */
export function refresh(
  deck: Deck,
  progress?: (done: number, total: number) => void,
): RefreshResult {
  // What follows, and the rows loaded after it, judge processes as they are now (the resume guard).
  deck.platform.proc.dropSnapshot?.();
  const ingest = ingestSpool(deck);
  const { observed } = reconcile(deck);
  const scan = scanTranscripts(deck, progress);
  sweepLocks(deck);
  return { ingest, observed, scan };
}
