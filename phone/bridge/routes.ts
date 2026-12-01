import { tokenMatches } from './auth';
import type { Posts } from './posts';
import type { Tab } from './tabs';

export type Request = { method: string; path: string; query: Record<string, string>; auth?: string | null; body?: string };
export type Reply = { status: number; body: unknown };
export type Deps = {
  token: string;
  tabs: () => Tab[];
  posts: Posts;
  send: (pane: number, text: string) => Promise<void>;
  now: () => number;
};

const MAX_MESSAGE = 4000;
// Tab and newline are a person's typing; any other control character could drive the terminal.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

const fail = (status: number, error: string): Reply => ({ status, body: { error } });
const number = (text: string | undefined) => (text !== undefined && /^\d+$/.test(text) ? Number(text) : undefined);

export async function handle(request: Request, deps: Deps): Promise<Reply> {
  if (!tokenMatches(request.auth, deps.token)) return fail(401, 'missing or wrong token');
  const { method, path } = request;

  if (method === 'GET' && path === '/v1/tabs') {
    const tabs = deps.tabs().map((tab) => ({ ...tab, latest: deps.posts.list({ pane: tab.pane })[0] }));
    return { status: 200, body: { tabs } };
  }

  if (method === 'GET' && path === '/v1/posts') {
    const posts = deps.posts.list({ pane: number(request.query.pane), after: number(request.query.after) });
    return { status: 200, body: { posts: posts.slice(0, 200) } };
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

  return fail(404, 'no such path');
}
