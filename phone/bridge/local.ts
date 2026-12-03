import { tokenMatches } from './auth';
import type { Context } from './context';
import type { Post } from './posts';
import type { Updates } from './updates';
import { type Deps, type Reply, handle } from './routes';
import type { Tab } from './tabs';

// The Summary page, for a browser tab on this Mac. Any web page can aim requests at
// 127.0.0.1, so this listener is narrower than the phone's: it cannot type into a terminal.

export type LocalRequest = { method: string; path: string; query: Record<string, string>; host?: string | null; auth?: string | null; body?: string };
export type LocalReply = Reply | { status: 200; html: string };
export type LocalDeps = {
  port: number;
  page: string;
  context: (tab: Tab) => Promise<Context>;
  /** Progress updates: the last one per issue or pull request, a drafter, and the poster. */
  updates: Updates;
  draft: (tab: Tab, context: Context, posts: Post[]) => Promise<string>;
  /** Posts `text` as a comment on `target` as the Mac's GitHub user; gives the comment's address. */
  comment: (target: string, text: string) => Promise<string>;
  /** As for the phone, with the local token in place of the phone's. */
  api: Deps;
};

// Read, and the opt-in switch. Not /message, not /react.
const SERVED = [/^GET \/v1\/tabs$/, /^GET \/v1\/posts$/, /^GET \/v1\/headlines$/, /^POST \/v1\/tabs\/\d+\/watch$/];

/** The token rides after the #: a browser never sends that part to a server or in a Referer. */
export const pageUrl = (port: number, pane: number, token: string) => `http://127.0.0.1:${port}/tab/${pane}#k=${token}`;

/** `--parent-pid N`: the bridge stops when process N is gone. Not 1: that is launchd, never gone. */
export function parentPid(args: string[]): number | undefined {
  const value = args[args.indexOf('--parent-pid') + 1];
  return args.includes('--parent-pid') && /^\d+$/.test(value ?? '') && Number(value) > 1 ? Number(value) : undefined;
}

export async function handleLocal(request: LocalRequest, deps: LocalDeps): Promise<LocalReply> {
  // A page on another site that resolves its own name to 127.0.0.1 still sends its own Host.
  if (request.host !== `127.0.0.1:${deps.port}`) return { status: 403, body: { error: 'this address is not served' } };
  const { method, path } = request;
  if (method === 'GET' && /^\/tab\/\d+$/.test(path)) return { status: 200, html: deps.page };
  if (!tokenMatches(request.auth, deps.api.token)) return { status: 401, body: { error: 'missing or wrong token' } };

  const own = /^\/v1\/tabs\/(\d+)\/(context|update|update\/draft)$/.exec(path);
  if (own) {
    const tab = deps.api.tabs().find((candidate) => candidate.pane === Number(own[1]));
    if (!tab) return { status: 404, body: { error: 'no main tab with that pane' } };
    const route = `${method} ${own[2]}`;
    if (route === 'GET context') return { status: 200, body: await deps.context(tab) };
    if (route === 'GET update' || route === 'POST update/draft' || route === 'POST update') return update(route, tab, request.body, deps);
    return { status: 404, body: { error: 'no such path' } };
  }
  if (!SERVED.some((route) => route.test(`${method} ${path}`))) return { status: 404, body: { error: 'no such path' } };
  return handle(request, deps.api);
}

const MAX_UPDATE = 8000;
// Tab and newline are a person's typing; other control characters have no place in a comment.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

/** Where an update may go (only the tab's own links: a page cannot aim one elsewhere), how
 *  much news there is since the last one, a draft of the next, and posting it. */
async function update(route: string, tab: Tab, body: string | undefined, deps: LocalDeps): Promise<LocalReply> {
  const context = await deps.context(tab);
  const targets = [...(context.issues ?? []), ...(context.pr ? [context.pr.url] : [])];
  const last = deps.updates.last(targets);
  const news = deps.api.posts.list({ pane: tab.pane }).filter((post) => !post.mine && post.at > (last?.at ?? 0));
  if (route === 'GET update') return { status: 200, body: { targets, news: news.length, ...(last && { last }) } };
  if (route === 'POST update/draft') return { status: 200, body: { text: await deps.draft(tab, context, news) } };

  let asked: { target?: unknown; text?: unknown };
  try {
    asked = JSON.parse(body ?? '');
  } catch {
    return { status: 400, body: { error: 'expected JSON {target, text}' } };
  }
  const { target, text } = asked;
  if (typeof target !== 'string' || !targets.includes(target)) return { status: 400, body: { error: 'not one of this tab\'s issues or pull request' } };
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_UPDATE || CONTROL.test(text))
    return { status: 400, body: { error: `an update is 1 to ${MAX_UPDATE} characters of plain text` } };
  const url = await deps.comment(target, text.trim());
  deps.updates.record(target, deps.api.now(), url);
  return { status: 200, body: { url } };
}
