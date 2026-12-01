import { newText } from './delta';
import type { Verdict } from './summarise';
import type { Tab } from './tabs';

export type WatchDeps = {
  /** Whether the phone opted this pane in. Nothing leaves a pane that is not. */
  watched: (pane: number) => boolean;
  tabs: () => Tab[];
  read: (pane: number) => Promise<string>;
  /** The post for this text, or nothing when it is not worth one. `soFar`: the text is the
   *  session up to the opt-in rather than news since the last look. */
  summarise: (tab: Tab, news: string, soFar: boolean) => Promise<Verdict | undefined>;
  /** `asks`: the tab is waiting on its owner. */
  post: (tab: Tab, text: string, asks?: true) => void;
  /** Characters; less is a prompt or a spinner. */
  minNews: number;
  problem: (tab: Tab, error: unknown) => void;
};

/** One look at every opted-in tab per call: reads its text and posts a summary of the news. */
export function watcher(deps: WatchDeps): () => Promise<void> {
  // What each pane showed at the last look. The first look after opting in has none, so it
  // summarises the session so far: the owner asked to follow the tab and wants to catch up.
  const seen = new Map<number, string>();
  return async () => {
    const tabs = deps.tabs();
    for (const pane of seen.keys()) if (!tabs.some((tab) => tab.pane === pane && deps.watched(pane))) seen.delete(pane);
    for (const tab of tabs) {
      if (!deps.watched(tab.pane)) continue;
      try {
        const text = await deps.read(tab.pane);
        const before = seen.get(tab.pane);
        const soFar = before === undefined;
        const news = newText(before ?? '', text);
        if (!soFar && news.length < deps.minNews) continue; // keep the baseline: small news adds up
        seen.set(tab.pane, text);
        if (!news) continue;
        const summary = await deps.summarise(tab, news, soFar);
        if (summary && deps.watched(tab.pane)) deps.post(tab, summary.text, summary.asks);
      } catch (error) {
        deps.problem(tab, error);
      }
    }
  };
}
