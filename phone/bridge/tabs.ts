export type Tab = { pane: number; name: string; cwd: string; claude: boolean };

/**
 * The main (root) tabs from wezterm's saved tab file: `cwd<TAB>pane[<TAB>key=value...]`.
 * Child tabs are indented; `#` lines are the back/forward history.
 */
export function mainTabs(file: string): Tab[] {
  const tabs: Tab[] = [];
  for (const line of file.split('\n')) {
    if (!line || line.startsWith(' ') || line.startsWith('#')) continue;
    const [cwd, pane, ...extra] = line.split('\t');
    if (!cwd || !/^\d+$/.test(pane ?? '')) continue;
    const name = cwd.replace(/\/+$/, '').split('/').pop() || '/';
    tabs.push({ pane: Number(pane), name, cwd, claude: extra.some((field) => field.startsWith('claude=')) });
  }
  return tabs;
}
