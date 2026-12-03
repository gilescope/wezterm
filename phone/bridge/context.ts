import type { Tab } from './tabs';

/** One entry of a stack file (`~/git/<org>/stack.md`): what a checkout's work is for. */
export type StackEntry = { name: string; status: string; path: string; why?: string; doing?: string; branch?: string; ref?: string; next?: string };

/** What a tab is for, at a glance. Only `cwd` is certain; the rest is there when known. */
export type Context = { cwd: string; branch?: string; name?: string; status?: string; why?: string; doing?: string; ref?: string; next?: string; nextFrom?: string;
  /** The branch's pull request, and the issues the work is for: what a progress update may be posted to. */
  pr?: { url: string; state: string }; issues?: string[] };

/** A pull request, boiled down to what decides the next action. */
export type PrState = { state: string; draft: boolean; review: string; failing: number; pending: number };
/** A pull request found on GitHub: its state, address and the issues it says it closes. */
export type FoundPr = PrState & { url: string; issues?: string[] };

/** The next action a pull request implies, in the order things block: red CI before
 *  review, review before merge. "Yours:" marks one only the owner can take. */
export function nextFromPr(pr: PrState): string {
  const checks = (n: number) => (n === 1 ? '1 check' : `${n} checks`);
  if (pr.state === 'MERGED') return 'Merged: end the stack entry and delete the branch.';
  if (pr.state === 'CLOSED') return 'Closed without merging: reopen it or end the stack entry.';
  if (pr.failing) return `Fix CI: ${checks(pr.failing)} ${pr.failing === 1 ? 'is' : 'are'} red.`;
  if (pr.pending) return `Wait for CI: ${checks(pr.pending)} still running.`;
  if (pr.review === 'CHANGES_REQUESTED') return 'Address the review: changes were requested.';
  if (pr.draft) return 'Yours: CI is green. Read the diff, then mark it ready or merge it.';
  if (pr.review === 'APPROVED') return 'Yours: approved and green. Merge it.';
  return 'Yours: CI is green. Review it, or merge it.';
}

export type ContextIo = {
  home: string;
  /** The root of the git checkout holding this directory, if it is in one. */
  toplevel: (cwd: string) => Promise<string | undefined>;
  branch: (cwd: string) => Promise<string | undefined>;
  /** The text of every stack file. */
  stacks: () => Promise<string[]>;
  /** The pull request at this address, or for this branch of the checkout at `cwd`;
   *  undefined when there is none or it cannot be had. */
  pr: (target: string, cwd: string) => Promise<FoundPr | undefined>;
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

const ISSUE = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+/g;
const PULL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;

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
  const found: Context = { ...context };
  if (entry) {
    const { name, status, why, doing, ref } = entry;
    Object.assign(found, { name, status }, why && { why }, doing && { doing }, ref && { ref });
  }
  // The entry's pull request, else the branch's own. The default branch has none of its own.
  const ref = entry?.ref && PULL.test(entry.ref) ? entry.ref : undefined;
  const target = ref ?? (['main', 'master'].includes(branch) ? undefined : branch);
  const pr = target ? await io.pr(target, tab.cwd) : undefined;
  if (pr) found.pr = { url: pr.url, state: pr.state };
  const issues = [...new Set([
    ...(entry?.ref?.match(ISSUE) ?? []),
    ...(pr?.issues ?? []),
    ...`${entry?.why ?? ''} ${entry?.doing ?? ''}`.match(ISSUE) ?? [],
  ])];
  if (issues.length) found.issues = issues;
  // A next action someone wrote down wins; else an open pull request implies one.
  if (entry?.next) return { ...found, next: entry.next, nextFrom: 'stack entry' };
  return pr ? { ...found, next: nextFromPr(pr), nextFrom: 'pull request' } : found;
}
