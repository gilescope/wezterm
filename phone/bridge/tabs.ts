export type Tab = { pane: number; name: string; cwd: string; claude: boolean; org?: string };

// A GitHub login: letters, digits and single hyphens, up to 39.
export const ORG = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** The GitHub org a checkout belongs to, by the ~/git/<org>/<repo> habit. The org1 mirror
 *  (~/git/org1/direct/<org>/<repo>) names the real org one level further down. */
function orgOf(cwd: string): string | undefined {
  const path = /\/git\/(?:org1\/direct\/)?([^/]+)\/[^/]+/.exec(cwd);
  return path && ORG.test(path[1]) ? path[1] : undefined;
}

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
    const org = orgOf(cwd);
    tabs.push({ pane: Number(pane), name, cwd, claude: extra.some((field) => field.startsWith('claude=')), ...(org && { org }) });
  }
  return tabs;
}
