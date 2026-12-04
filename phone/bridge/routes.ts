import { tokenMatches } from './auth';
import { type Posts, headlines } from './posts';
import { type Checkout, type Pr, type PrDetail, type Verdicts, detailQuery, triaged } from './prs';
import { ORG, type Tab } from './tabs';

export type Request = { method: string; path: string; query: Record<string, string>; auth?: string | null; body?: string };
export type Reply = { status: number; body: unknown; type?: string };
export type Deps = {
  token: string;
  tabs: () => Tab[];
  posts: Posts;
  send: (pane: number, text: string) => Promise<void>;
  now: () => number;
  /** Panes the phone opted in to being read and summarised. */
  watched: (pane: number) => boolean;
  watch: (pane: number, on: boolean) => void;
  /** The last `lines` lines of a pane, screen and scrollback, as plain text. */
  screen: (pane: number, lines: number) => Promise<string>;
  /** An org's GitHub picture, as PNG bytes; undefined when there is none to be had. */
  avatar: (org: string) => Promise<Uint8Array | undefined>;
  /** My open pull requests and those asking for my review; the verdicts given them; the tabs' branches. */
  prs: () => Promise<Pr[]>;
  /** A pull request in full, by address, from the git-bug store; undefined when it holds no such one. */
  prDetail: (url: string) => Promise<(PrDetail & { pr: Pr }) | undefined>;
  verdicts: Verdicts;
  checkouts: () => Promise<Checkout[]>;
};

const MAX_MESSAGE = 4000;
const SCREEN_LINES = 500, MAX_SCREEN_LINES = 5000;
// Tab and newline are a person's typing; any other control character could drive the terminal.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

// A reaction is typed into the tab for Claude to read, so the set is closed.
const REACTIONS = ['👍', '👎', '❤️'];

const fail = (status: number, error: string): Reply => ({ status, body: { error } });
const number = (text: string | undefined) => (text !== undefined && /^\d+$/.test(text) ? Number(text) : undefined);

export async function handle(request: Request, deps: Deps): Promise<Reply> {
  if (!tokenMatches(request.auth, deps.token)) return fail(401, 'missing or wrong token');
  const { method, path } = request;

  if (method === 'GET' && path === '/v1/tabs') {
    const tabs = deps.tabs().map((tab) => ({ ...tab, watched: deps.watched(tab.pane), latest: deps.posts.list({ pane: tab.pane })[0] }));
    return { status: 200, body: { tabs } };
  }

  if (method === 'GET' && path === '/v1/posts') {
    const posts = deps.posts.list({ pane: number(request.query.pane), after: number(request.query.after) });
    return { status: 200, body: { posts: posts.slice(0, 200) } };
  }

  if (method === 'GET' && path === '/v1/headlines') {
    return { status: 200, body: { headlines: headlines(deps.posts.list({ pane: number(request.query.pane) })) } };
  }

  // The whole terminal, for reading on the phone. Not the opt-in's business: that governs
  // what goes to Claude, and this goes only to the owner.
  const screen = /^\/v1\/tabs\/(\d+)\/screen$/.exec(path);
  if (method === 'GET' && screen) {
    const tab = deps.tabs().find((candidate) => candidate.pane === Number(screen[1]));
    if (!tab) return fail(404, 'no main tab with that pane');
    const lines = Math.min(number(request.query.lines) || SCREEN_LINES, MAX_SCREEN_LINES);
    const text = (await deps.screen(tab.pane, lines)).replace(/[ \t]+$/gm, '').replace(/\n+$/, '');
    return { status: 200, body: { pane: tab.pane, text, at: deps.now() } };
  }

  if (method === 'GET' && path === '/v1/prs') {
    const [prs, checkouts] = await Promise.all([deps.prs(), deps.checkouts()]);
    return { status: 200, body: { prs: triaged(prs, deps.verdicts, checkouts) } };
  }

  // Any pull request the git-bug store holds, read from there: the list's, or one a tab linked to.
  if (method === 'GET' && path === '/v1/prs/detail') {
    const url = request.query.url ?? '';
    if (!detailQuery(url)) return fail(400, 'url must be a pull request: https://github.com/<owner>/<repo>/pull/<n>');
    const [found, checkouts] = await Promise.all([deps.prDetail(url), deps.checkouts()]);
    if (!found) return fail(404, `the git-bug store has no ${url}: its repository is not mirrored, or the sync (every 30 minutes) has not reached it`);
    const [pr] = triaged([found.pr], deps.verdicts, checkouts);
    return { status: 200, body: { ...found, pr } };
  }

  if (method === 'POST' && path === '/v1/prs/verdict') {
    let asked: { url?: unknown; verdict?: unknown };
    try {
      asked = JSON.parse(request.body ?? '');
    } catch {
      return fail(400, 'body must be JSON: {"url": "...", "verdict": "boring" | "land" | null}');
    }
    const { url, verdict } = asked;
    if (verdict !== null && verdict !== 'boring' && verdict !== 'land') return fail(400, 'verdict must be "boring", "land" or null');
    if (typeof url !== 'string' || !(await deps.prs()).some((pr) => pr.url === url)) return fail(400, 'not one of the pull requests listed');
    deps.verdicts.set(url, verdict, deps.now());
    return { status: 200, body: { url, verdict } };
  }

  // Only the orgs the tabs are in: the bridge is no proxy for fetching anything from GitHub.
  const avatar = /^\/v1\/orgs\/([^/]+)\/avatar$/.exec(path);
  if (method === 'GET' && avatar) {
    const org = avatar[1];
    if (!ORG.test(org) || !deps.tabs().some((tab) => tab.org === org)) return fail(404, 'no tab is in that org');
    const png = await deps.avatar(org);
    if (!png) return fail(404, 'no picture for that org');
    return { status: 200, body: png, type: png[0] === 0xff && png[1] === 0xd8 ? 'image/jpeg' : 'image/png' };
  }

  const message = /^\/v1\/tabs\/(\d+)\/message$/.exec(path);
  if (method === 'POST' && message) {
    const tab = deps.tabs().find((candidate) => candidate.pane === Number(message[1]));
    if (!tab) return fail(404, 'no main tab with that pane');
    let text: unknown;
    try {
      text = JSON.parse(request.body ?? '').text;
    } catch {
      return fail(400, 'body must be JSON: {"text": "..."}');
    }
    if (typeof text !== 'string' || !text.trim()) return fail(400, 'text is empty');
    if (text.length > MAX_MESSAGE) return fail(400, `text is over ${MAX_MESSAGE} characters`);
    if (CONTROL.test(text)) return fail(400, 'text holds control characters');
    await deps.send(tab.pane, text);
    const post = deps.posts.add({ pane: tab.pane, tab: tab.name, text, at: deps.now(), mine: true });
    return { status: 200, body: { post } };
  }

  const react = /^\/v1\/posts\/(\d+)\/react$/.exec(path);
  if (method === 'POST' && react) {
    let emoji: unknown;
    try {
      emoji = JSON.parse(request.body ?? '').emoji;
    } catch {
      return fail(400, 'body must be JSON: {"emoji": "👍"}');
    }
    if (typeof emoji !== 'string' || !REACTIONS.includes(emoji)) return fail(400, `emoji must be one of ${REACTIONS.join(' ')}`);
    const post = deps.posts.get(Number(react[1]));
    if (!post) return fail(404, 'no such post');
    if (post.mine) return fail(400, 'that post is your own message');
    const tab = deps.tabs().find((candidate) => candidate.pane === post.pane);
    if (!tab) return fail(404, 'the tab of that post has gone');
    // In a shell the emoji and Enter would run as a command.
    if (!tab.claude) return fail(409, 'Claude is not running in that tab');
    await deps.send(tab.pane, emoji);
    return { status: 200, body: { post: deps.posts.react(post.id, emoji) } };
  }

  const watch = /^\/v1\/tabs\/(\d+)\/watch$/.exec(path);
  if (method === 'POST' && watch) {
    const tab = deps.tabs().find((candidate) => candidate.pane === Number(watch[1]));
    if (!tab) return fail(404, 'no main tab with that pane');
    let on: unknown;
    try {
      on = JSON.parse(request.body ?? '').on;
    } catch {
      return fail(400, 'body must be JSON: {"on": true}');
    }
    if (typeof on !== 'boolean') return fail(400, '"on" must be true or false');
    deps.watch(tab.pane, on);
    return { status: 200, body: { pane: tab.pane, watched: on } };
  }

  return fail(404, 'no such path');
}
