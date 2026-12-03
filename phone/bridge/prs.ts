// Pull requests to triage on the phone: mine and those asking for my review, each marked
// boring or one I want landed. The verdict is mine alone; nothing is said to GitHub.

export type Checks = 'pass' | 'fail' | 'pending' | 'none';
export type Pr = { repo: string; number: number; title: string; url: string; draft: boolean; checks: Checks; review: string;
  updated: number; branch: string; mine: boolean };
export type Verdict = 'boring' | 'land';
/** The main tab whose checkout is on a branch: where a pull request is being worked on. */
export type Checkout = { pane: number; repo: string; branch: string };

const FIELDS = `number title url isDraft updatedAt headRefName reviewDecision repository { nameWithOwner }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`;

/** The two lists, asked as separate calls: together they outrun GitHub's ~10 s gateway (a 502).
 *  Review requests are the ones naming me, not my teams: those run to hundreds. */
export const PR_QUERIES = {
  mine: 'is:pr is:open author:@me archived:false',
  review: 'is:pr is:open user-review-requested:@me archived:false',
};
export const prQuery = (search: string) =>
  `query { s: search(query: "${search}", type: ISSUE, first: 25) { nodes { ... on PullRequest { ${FIELDS} } } } }`;

const CHECKS: Record<string, Checks> = { SUCCESS: 'pass', FAILURE: 'fail', ERROR: 'fail', PENDING: 'pending', EXPECTED: 'pending' };

// biome-ignore lint/suspicious/noExplicitAny: GitHub's answer, read defensively
export function parsePrs(answer: any): Pr[] {
  const seen = new Map<string, Pr>();
  for (const [list, mine] of [['mine', true], ['review', false]] as const) {
    for (const node of answer?.data?.[list]?.nodes ?? []) {
      if (!node?.url || seen.has(node.url)) continue;
      const state = node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
      seen.set(node.url, {
        repo: node.repository?.nameWithOwner ?? '', number: node.number, title: node.title ?? '', url: node.url, draft: Boolean(node.isDraft),
        checks: CHECKS[state] ?? 'none', review: node.reviewDecision ?? '', updated: Date.parse(node.updatedAt) || 0,
        branch: node.headRefName ?? '', mine,
      });
    }
  }
  return [...seen.values()];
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
