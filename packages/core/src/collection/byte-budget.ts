/**
 * Serialized-size budgeting for the chrome.storage.local stores. A count cap
 * alone doesn't bound bytes (an entry's `src`/`thumbnailSrc` can be a full
 * base64 data URL), and the shared local quota is ~5MB with no unlimitedStorage,
 * so history / favourites / excluded / the download queue each bound their
 * newest-first list by serialized size too.
 *
 * Size is measured in UTF-8 bytes — the unit chrome.storage.local actually
 * quotas against. `JSON.stringify(x).length` counts UTF-16 code units, which
 * undercounts multi-byte text (CJK/Cyrillic/Arabic ≈ 3× under, emoji ≈ 2×): a
 * page title copied into an entry is routinely non-Latin, so that error is not
 * an edge case and can let a store believe it is under budget while the real
 * payload is far larger.
 */

const encoder = new TextEncoder();

/** UTF-8 byte length of a value's JSON serialization. */
export function jsonByteSize(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length;
}

/** An entry above this share of the budget is dropped before any smaller one. */
const BULKY_SHARE = 0.1;

/**
 * Trim a list, ordered by keep-priority (newest-first), to a UTF-8 byte budget.
 * Bulky entries (inline base64 images) go first, largest first, so one of them
 * can't push out hundreds of small ones; then the oldest go. Always keeps at
 * least one entry even if it alone is over budget.
 */
export function withinByteBudget<T>(entries: T[], maxBytes: number): T[] {
  let kept = entries.map((entry) => ({ entry, size: jsonByteSize(entry) }));
  let total = kept.reduce((n, k) => n + k.size, 0);
  const drop = new Set<(typeof kept)[number]>();
  const bulky = kept.filter((k) => k.size > maxBytes * BULKY_SHARE).reverse().sort((a, b) => b.size - a.size);
  for (const k of bulky) {
    if (total <= maxBytes || drop.size === kept.length - 1) break;
    drop.add(k);
    total -= k.size;
  }
  kept = kept.filter((k) => !drop.has(k));
  while (total > maxBytes && kept.length > 1) total -= kept.pop()!.size;
  return kept.map((k) => k.entry);
}
