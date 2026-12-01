import { newText } from './delta';
import type { Tab } from './tabs';

export type WatchDeps = {
  /** Whether the phone opted this pane in. Nothing leaves a pane that is not. */
  watched: (pane: number) => boolean;
  tabs: () => Tab[];
  read: (pane: number) => Promise<string>;
  /** The post for this news, or nothing when it is not worth one. */
  summarise: (tab: Tab, news: string) => Promise<string | undefined>;
  post: (tab: Tab, text: string) => void;
  /** Characters; less is a prompt or a spinner. */
  minNews: number;
  problem: (tab: Tab, error: unknown) => void;
};

/** One look at every opted-in tab per call: reads its text and posts a summary of the news. */
export function watcher(deps: WatchDeps): () => Promise<void> {
  // What each pane showed at the last look. The first look after opting in is only a
  // baseline: text from before the opt-in (or from while opted out) is never sent.
  const seen = new Map<number, string>();
  return async () => {
    const tabs = deps.tabs();
    for (const pane of seen.keys()) if (!tabs.some((tab) => tab.pane === pane && deps.watched(pane))) seen.delete(pane);
    for (const tab of tabs) {
      if (!deps.watched(tab.pane)) continue;
      try {
        const text = await deps.read(tab.pane);
        const before = seen.get(tab.pane);
        const news = before === undefined ? '' : newText(before, text);
        if (before !== undefined && news.length < deps.minNews) continue; // keep the baseline: small news adds up
        seen.set(tab.pane, text);
        if (!news) continue;
        const summary = await deps.summarise(tab, news);
        if (summary && deps.watched(tab.pane)) deps.post(tab, summary);
      } catch (error) {
        deps.problem(tab, error);
      }
    }
  };
}
