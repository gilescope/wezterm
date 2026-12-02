/**
 * The lines of `next` that `prev` did not hold, in order. A full-screen program repaints
 * rather than appends, so this compares line counts, not positions. Capped from the end,
 * on a line boundary.
 */
export function newText(prev: string, next: string, cap = 8000): string {
  const seen = new Map<string, number>();
  for (const line of prev.split('\n')) {
    const key = line.trimEnd();
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const fresh: string[] = [];
  for (const line of next.split('\n')) {
    const key = line.trimEnd();
    if (!key.trim()) continue;
    const left = seen.get(key) ?? 0;
    if (left > 0) seen.set(key, left - 1);
    else fresh.push(key);
  }
  let size = -1;
  let from = fresh.length;
  while (from > 0 && size + 1 + fresh[from - 1].length <= cap) size += 1 + fresh[--from].length;
  return fresh.slice(from).join('\n');
}
