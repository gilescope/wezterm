import type { Tab } from './tabs';

/** One entry of a stack file (`~/git/<org>/stack.md`): what a checkout's work is for. */
export type StackEntry = { name: string; status: string; path: string; why?: string; doing?: string; branch?: string; ref?: string; next?: string };

/** What a tab is for, at a glance. Only `cwd` is certain; the rest is there when known. */
export type Context = { cwd: string; branch?: string; name?: string; status?: string; why?: string; doing?: string; ref?: string; next?: string };

export type ContextIo = {
  home: string;
  /** The root of the git checkout holding this directory, if it is in one. */
  toplevel: (cwd: string) => Promise<string | undefined>;
  branch: (cwd: string) => Promise<string | undefined>;
  /** The text of every stack file. */
  stacks: () => Promise<string[]>;
};

export function parseStack(text: string): StackEntry[] {
  const entries: StackEntry[] = [];
  for (const block of text.split(/^### /m).slice(1)) {
    const lines = block.split('\n');
    // `- <glyph> <status> · `<path>``
    const head = /^- \S+ (\w+) · `([^`]+)`/.exec(lines[1] ?? '');
    if (!head) continue;
    const field = (pattern: RegExp) => lines.map((line) => pattern.exec(line)?.[1]?.trim()).find(Boolean);
    const entry: StackEntry = { name: lines[0].trim(), status: head[1], path: head[2] };
    const why = field(/^- \*\*Why:\*\* (.+)$/);
    const doing = field(/^- Doing: (.+)$/);
    const branch = field(/^- Branch: `([^`]+)`/);
    const ref = field(/^- Ref: (https:\/\/\S+)/);
    if (why) entry.why = why;
    if (doing) entry.doing = doing;
    if (branch) entry.branch = branch;
    if (ref) entry.ref = ref;
    const next = field(/^- Next: (.+)$/);
    if (next) entry.next = next;
    entries.push(entry);
  }
  return entries;
}

export async function contextOf(tab: Tab, io: ContextIo): Promise<Context> {
  const short = (path: string) => (path === io.home || path.startsWith(`${io.home}/`) ? `~${path.slice(io.home.length)}` : path);
  const context: Context = { cwd: short(tab.cwd.replace(/\/+$/, '') || '/') };
  const top = await io.toplevel(tab.cwd);
  if (!top) return context;
  const branch = await io.branch(tab.cwd);
  if (!branch) return context;
  context.branch = branch;
  // Checkout and branch must both match: another branch's purpose would be a wrong banner.
  const entry = (await io.stacks()).flatMap(parseStack).find((e) => e.path === short(top) && e.branch === branch);
  if (!entry) return context;
  const { name, status, why, doing, ref, next } = entry;
  return { ...context, name, status, ...(why && { why }), ...(doing && { doing }), ...(ref && { ref }), ...(next && { next }) };
}
