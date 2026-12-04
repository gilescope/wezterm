// Pull requests to triage on the phone: mine and those asking for my review, each marked
// boring or one I want landed. The verdict is mine alone; nothing is said to GitHub.

export type Checks = 'pass' | 'fail' | 'pending' | 'none';
export type Pr = { id: string; repo: string; number: number; title: string; url: string; draft: boolean; checks: Checks; review: string;
  updated: number; branch: string; mine: boolean };
export type Verdict = 'boring' | 'land';
/** The main tab whose checkout is on a branch: where a pull request is being worked on. */
export type Checkout = { pane: number; repo: string; branch: string };

/** Asked of the local git-bug server (`git-bug webui --root ~/git/org1/direct`), the one
 *  process that talks to GitHub: every repository at once, answered from its own store, so
 *  the list works offline and costs GitHub nothing. `live` is its cached current state. */
const WHO = 'author { login displayName }';
const BUG = `id title status originUrl headRef lastEdit ${WHO} live { reviewRequests reviewDecision checks isDraft updatedAt }`;
export const GITBUG_QUERY = `{ githubViewer repositories(first: 1000) { nodes { name
  allBugs(query: "kind:pr status:open status:draft", first: 1000) { nodes { ${BUG} } } } } }`;

const CHECKS: Record<string, Checks> = { SUCCESS: 'pass', FAILURE: 'fail', ERROR: 'fail', PENDING: 'pending', EXPECTED: 'pending' };

// biome-ignore lint/suspicious/noExplicitAny: the server's answer, read defensively
function toPr(repo: string, bug: any, me: string): Pr | undefined {
  const url: string = bug?.originUrl ?? '';
  const number = Number(/\/pull\/(\d+)$/.exec(url)?.[1]);
  if (!number) return undefined;
  const live = bug.live ?? {};
  return {
    id: bug.id ?? '', repo, number, title: bug.title ?? '', url, draft: bug.status === 'DRAFT' || Boolean(live.isDraft),
    checks: CHECKS[live.checks] ?? 'none', review: live.reviewDecision ?? '',
    updated: Date.parse(live.updatedAt ?? bug.lastEdit) || 0, branch: (bug.headRef ?? '').replace(/^refs\/heads\//, ''),
    mine: Boolean(me) && bug.author?.login === me,
  };
}

/** Mine, and those whose review is requested from me by name (team requests run to hundreds).
 *  Without the viewer's login nothing is mine, so the answer is empty rather than everyone's. */
// biome-ignore lint/suspicious/noExplicitAny: the server's answer, read defensively
export function parseGitBug(answer: any): Pr[] {
  const me = answer?.data?.githubViewer;
  if (!me) return [];
  return (answer.data.repositories?.nodes ?? []).flatMap((repo: { name: string; allBugs?: { nodes?: unknown[] } }) =>
    (repo?.allBugs?.nodes ?? []).flatMap((bug) => {
      const pr = toPr(repo.name, bug, me);
      return pr && (pr.mine || ((bug as { live?: { reviewRequests?: string[] } }).live?.reviewRequests ?? []).includes(me)) ? [pr] : [];
    }));
}

/** What one pull request says: its description, then comments, reviews and line notes. */
export type PrEvent = { kind: 'comment' | 'review' | 'note'; who: string; at: number; text: string; state?: string; path?: string; line?: number };
export type PrDetail = { state: string; base: string; labels: string[]; author: string; body: string; events: PrEvent[] };

/** One pull request from the git-bug store, found by the address it was imported from: any
 *  pull request in a mirrored repository, mine or not, open or long merged. Offline, like the list. */
export const PR_DETAIL_QUERY = `query ($repo: String!, $q: String!) { githubViewer repository(ref: $repo) { name
  allBugs(query: $q, first: 1) { nodes { ${BUG} baseRef mergeCommit labels { name }
  timeline(first: 500) { nodes { __typename
    ... on BugCreateTimelineItem { message createdAt ${WHO} }
    ... on BugAddCommentTimelineItem { message createdAt ${WHO} }
    ... on BugAddReviewTimelineItem { state body date ${WHO} }
    ... on BugAddReviewCommentTimelineItem { body path startLine date ${WHO} } } } } } } }`;

/** The variables for PR_DETAIL_QUERY. git-bug's query language has no escaping, so the address
 *  is spliced in only when it is plainly a pull request's: nothing in it can close the quotes. */
export function detailQuery(url: string): { repo: string; q: string } | undefined {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+$/.exec(url);
  return match ? { repo: match[1], q: `kind:pr metadata:github-url:"${url}"` } : undefined;
}

// biome-ignore lint/suspicious/noExplicitAny: the server's answer, read defensively
export function parseDetail(answer: any): (PrDetail & { pr: Pr }) | undefined {
  const repo = answer?.data?.repository;
  const bug = repo?.allBugs?.nodes?.[0];
  const pr = bug && toPr(repo.name, bug, answer.data.githubViewer ?? '');
  if (!pr) return undefined;
  // biome-ignore lint/suspicious/noExplicitAny: as above
  const who = (item: any) => item?.author?.login || item?.author?.displayName || 'someone';
  let body = '';
  const events: PrEvent[] = [];
  for (const item of bug.timeline?.nodes ?? []) {
    const at = Date.parse(item.createdAt ?? item.date) || 0;
    switch (item.__typename) {
      case 'BugCreateTimelineItem': body = item.message ?? ''; break;
      case 'BugAddCommentTimelineItem': events.push({ kind: 'comment', who: who(item), at, text: item.message ?? '' }); break;
      case 'BugAddReviewCommentTimelineItem':
        events.push({ kind: 'note', who: who(item), at, text: item.body ?? '', path: item.path, line: item.startLine });
        break;
      case 'BugAddReviewTimelineItem':
        // GitHub files every batch of line notes under an empty COMMENTED review: nothing to read.
        if (item.body || item.state !== 'COMMENTED') events.push({ kind: 'review', who: who(item), at, text: item.body ?? '', state: item.state });
        break;
    }
  }
  events.sort((a, b) => a.at - b.at);
  return {
    pr, state: bug.mergeCommit ? 'merged' : String(bug.status ?? '').toLowerCase(),
    base: (bug.baseRef ?? '').replace(/^refs\/heads\//, ''), labels: (bug.labels ?? []).map((label: { name: string }) => label.name),
    author: who(bug), body, events,
  };
}

/** To triage first (it wants a look), then the ones to land, then the boring; newest first in each. */
export function triaged(prs: Pr[], verdicts: Verdicts, checkouts: Checkout[]) {
  const rank = (pr: Pr) => ({ undefined: 0, land: 1, boring: 2 })[`${verdicts.get(pr.url)}` as 'undefined' | Verdict];
  return prs
    .map((pr) => {
      const verdict = verdicts.get(pr.url);
      const pane = checkouts.find((c) => c.repo.toLowerCase() === pr.repo.toLowerCase() && c.branch === pr.branch)?.pane;
      return { ...pr, ...(verdict && { verdict }), ...(pane !== undefined && { pane }) };
    })
    .sort((a, b) => rank(a) - rank(b) || b.updated - a.updated);
}

/** The verdict per pull request, by address. */
export class Verdicts {
  private byUrl = new Map<string, { verdict: Verdict; at: number }>();

  static from(saved: string): Verdicts {
    const verdicts = new Verdicts();
    try {
      for (const [url, entry] of Object.entries(JSON.parse(saved) as Record<string, { verdict: Verdict; at: number }>)) verdicts.byUrl.set(url, entry);
    } catch {
      // A damaged file forgets the verdicts: those pull requests come back to be triaged.
    }
    return verdicts;
  }

  dump(): string {
    return JSON.stringify(Object.fromEntries(this.byUrl));
  }

  get(url: string): Verdict | undefined {
    return this.byUrl.get(url)?.verdict;
  }

  set(url: string, verdict: Verdict | null, at: number) {
    if (verdict) this.byUrl.set(url, { verdict, at });
    else this.byUrl.delete(url);
  }
}
