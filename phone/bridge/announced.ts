// Lines said aloud by `announcer`, which journals each one (with the wezterm pane that
// spoke it) to said.jsonl. They join the feed under that tab: spoken news is gone once
// said, and muted or quiet-hour news is never heard at all.
import type { Post } from './posts';
import type { Tab } from './tabs';

export type Level = 'ok' | 'warn' | 'err' | 'run';
export type Said = { at: number; level: Level; pane: number; text: string };

const LEVELS: readonly string[] = ['ok', 'warn', 'err', 'run'];

/** Reads the journal as it grows. Keeps a trailing partial line for the next read and
 *  passes only announcements newer than `since`, so a re-read or restart repeats nothing. */
export class Journal {
  private partial = '';
  constructor(public since: number) {}

  read(chunk: string): Said[] {
    const lines = (this.partial + chunk).split('\n');
    this.partial = lines.pop() ?? '';
    const said: Said[] = [];
    for (const line of lines) {
      let s: any;
      try {
        s = JSON.parse(line);
      } catch {
        continue;
      }
      const valid = typeof s?.at === 'number' && Number.isInteger(s.pane) && LEVELS.includes(s.level) && typeof s.text === 'string';
      if (!valid || s.at <= this.since) continue;
      this.since = s.at;
      said.push({ at: s.at, level: s.level, pane: s.pane, text: s.text });
    }
    return said;
  }
}

export function announcedPost(said: Said, tabs: Tab[]): Omit<Post, 'id'> {
  const tab = tabs.find((t) => t.pane === said.pane)?.name ?? `pane ${said.pane}`;
  return { pane: said.pane, tab, at: said.at, text: said.text, level: said.level };
}

/** Time of the newest announcement already in the feed, else `otherwise`. */
export function lastAnnounced(posts: Post[], otherwise: number): number {
  const at = posts.filter((p) => p.level).map((p) => p.at);
  return at.length ? Math.max(...at) : otherwise;
}
