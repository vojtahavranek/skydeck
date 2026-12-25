// Whether there is memory for another session (design 7.8): the rule and its words, for restore
// before each batch and for a session that starts another one (S2 11.4).
import type { Deck } from './deck.ts';

/** Why there is not enough memory to start a session, or null; an unknown amount counts as enough. */
export function memoryShort(deck: Deck): string | null {
  const availableMb = deck.platform.proc.memAvailableMb();
  const minimumMb = deck.config.restoreMinFreeMb;
  return availableMb === null || availableMb >= minimumMb
    ? null
    : `only ${availableMb} MiB of memory available, less than restoreMinFreeMb (${minimumMb} MiB)`;
}
