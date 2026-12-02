import { tokenMatches } from './auth';
import type { Context } from './context';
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

  const context = /^\/v1\/tabs\/(\d+)\/context$/.exec(path);
  if (method === 'GET' && context) {
    const tab = deps.api.tabs().find((candidate) => candidate.pane === Number(context[1]));
    return tab ? { status: 200, body: await deps.context(tab) } : { status: 404, body: { error: 'no main tab with that pane' } };
  }
  if (!SERVED.some((route) => route.test(`${method} ${path}`))) return { status: 404, body: { error: 'no such path' } };
  return handle(request, deps.api);
}
