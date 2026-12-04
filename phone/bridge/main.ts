#!/usr/bin/env bun
// The Mac side of Tabfeed: watches wezterm's main tabs, asks Claude for a short post when a
// tab has news, and serves the feed (and a way to type into a tab) to the phone.
//   bun main.ts serve   run the bridge
//   bun main.ts pair    show the QR code the phone scans
//   bun main.ts page-url PANE   the Summary page of a main tab, for a browser tab on this Mac
import { X509Certificate, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Journal, announcedPost, lastAnnounced } from './announced';
import { cachedAvatar } from './avatars';
import { type Context, contextOf } from './context';
import { handleLocal, pageUrl, parentPid } from './local';
import { pairingLink } from './pairing';
import { type Post, Posts } from './posts';
import { type Checkout, GITBUG_QUERY, PR_DETAIL_QUERY, type Pr, Verdicts, detailQuery, parseDetail, parseGitBug } from './prs';
import { handle } from './routes';
import { SYSTEM, parseVerdict, summaryPrompt } from './summarise';
import { type Tab, mainTabs } from './tabs';
import { UPDATE_SYSTEM, Updates, updatePrompt } from './updates';
import { watcher } from './watch';

const env = process.env;
const STATE = env.TABFEED_STATE ?? join(homedir(), '.local/state/wezterm/phone');
const TABS_FILE = env.TABFEED_TABS ?? join(homedir(), '.local/state/wezterm/window0-tabs.txt');
const PORT = Number(env.TABFEED_PORT ?? 8443);
const BIND = env.TABFEED_BIND ?? '0.0.0.0';
const LOCAL_PORT = Number(env.TABFEED_LOCAL_PORT ?? 8444); // the Summary page, this Mac only
const EVERY_MS = Number(env.TABFEED_EVERY ?? 120) * 1000;
const MIN_NEWS = Number(env.TABFEED_MIN_NEWS ?? 80); // characters; less is a prompt or a spinner
const MODEL = env.TABFEED_MODEL ?? 'haiku';
const WEZTERM = env.TABFEED_WEZTERM ?? 'wezterm';
// Where `announcer` journals what it said (its state dir; see announcer's queue.rs).
const SAID = env.TABFEED_SAID ?? join(env.XDG_RUNTIME_DIR ?? join(homedir(), '.local/state'), 'announcer/said.jsonl');
// The git-bug server (launchd com.gilescope.git-bug-webui) that holds every PR offline.
const GITBUG = env.TABFEED_GITBUG ?? 'http://127.0.0.1:8645/graphql';
const CLAUDE = env.TABFEED_CLAUDE ?? join(homedir(), '.local/bin/claude');

const path = (name: string) => join(STATE, name);

function writePrivate(name: string, data: string | Uint8Array) {
  const temp = join(dirname(path(name)), `.${basename(name)}.tmp`); // beside it: a rename never crosses folders
  writeFileSync(temp, data, { mode: 0o600 });
  renameSync(temp, path(name)); // atomic: a crash never leaves half a file
}

async function run(cmd: string[], input?: string, timeoutMs = 15_000, cwd = STATE): Promise<string> {
  const child = Bun.spawn(cmd, { stdin: input === undefined ? 'ignore' : new Blob([input]), stdout: 'pipe', stderr: 'pipe', cwd });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  clearTimeout(timer);
  if (code !== 0) throw new Error(`${cmd[0]} ${cmd[1] ?? ''} exited ${code}: ${err.trim().slice(0, 200)}`);
  return out;
}

/** State directory, token and certificate: made once, private to this user. */
async function identity() {
  mkdirSync(STATE, { recursive: true, mode: 0o700 });
  chmodSync(STATE, 0o700);
  for (const name of ['token', 'local-token']) if (!existsSync(path(name))) writePrivate(name, randomBytes(32).toString('base64url'));
  if (!existsSync(path('cert.pem')) || !existsSync(path('key.pem'))) {
    await run(['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-days', '3650', '-subj', '/CN=tabfeed', '-keyout', path('key.pem'), '-out', path('cert.pem')]);
    chmodSync(path('key.pem'), 0o600);
  }
  const cert = readFileSync(path('cert.pem'), 'utf8');
  const pin = new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase();
  const localToken = readFileSync(path('local-token'), 'utf8').trim();
  return { token: readFileSync(path('token'), 'utf8').trim(), localToken, cert, key: readFileSync(path('key.pem'), 'utf8'), pin };
}

const tabs = (): Tab[] => {
  try {
    return mainTabs(readFileSync(TABS_FILE, 'utf8'));
  } catch {
    return [];
  }
};

const wez = (...args: string[]) => [WEZTERM, 'cli', '--no-auto-start', ...args];

async function send(pane: number, text: string) {
  // As a paste, so a multi-line message arrives whole; then Enter on its own.
  await run(wez('send-text', '--pane-id', String(pane)), text);
  await run(wez('send-text', '--pane-id', String(pane), '--no-paste'), '\r');
}

async function pair() {
  const { token, pin } = await identity();
  const host = `${(await run(['scutil', '--get', 'LocalHostName'])).trim()}.local`;
  const link = pairingLink({ host, port: PORT, token, pin });
  const png = path('pair.png');
  await run(['swift', join(import.meta.dir, 'qr.swift'), link, png], undefined, 120_000);
  chmodSync(png, 0o600);
  console.log(`Scan with the Tabfeed app (bridge at ${host}:${PORT}). The code holds the access token: keep it off shared screens.`);
  // Drawn by wezterm straight onto this terminal, so it needs the terminal, not a pipe.
  const shown = await Bun.spawn([WEZTERM, 'imgcat', '--width', '40', png], { stdio: ['inherit', 'inherit', 'ignore'] }).exited;
  if (shown !== 0) console.log(`(Could not draw the code here: run this in a wezterm tab, or open ${png}.)`);
  console.log(`\nNo camera? Paste this into the app instead:\n${link}`);
}

/** What a tab is for, from its checkout's entry in a stack file. Looked up at most once a minute: it asks GitHub about the pull request. */
const contexts = new Map<number, { at: number; cwd: string; context: Context }>();
async function context(tab: Tab): Promise<Context> {
  const cached = contexts.get(tab.pane);
  if (cached && cached.cwd === tab.cwd && Date.now() - cached.at < 60_000) return cached.context;
  const git = (...args: string[]) => run(['git', '-C', tab.cwd, ...args]).then((out) => out.trim() || undefined, () => undefined);
  const root = join(homedir(), 'git');
  const found = await contextOf(tab, {
    home: homedir(),
    toplevel: () => git('rev-parse', '--show-toplevel'),
    branch: () => git('branch', '--show-current'),
    pr: async (target, cwd) => {
      try {
        // A branch is looked up in the checkout's own origin first: in a fork, gh's default is
        // the upstream, where a branch of ours has no pull request.
        const origin = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec((await git('remote', 'get-url', 'origin')) ?? '')?.[1];
        const where = target.startsWith('https://') || !origin ? [] : ['--repo', origin];
        const fields = 'state,isDraft,reviewDecision,statusCheckRollup,url,closingIssuesReferences';
        const pr = JSON.parse(await run(['gh', 'pr', 'view', target, ...where, '--json', fields], undefined, 15_000, cwd));
        const checks: { status?: string; conclusion?: string; state?: string }[] = pr.statusCheckRollup ?? [];
        const bad = ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'];
        const failing = checks.filter((c) => bad.includes(c.conclusion ?? c.state ?? '')).length;
        const pending = checks.filter((c) => (c.status ? c.status !== 'COMPLETED' : c.state === 'PENDING' || c.state === 'EXPECTED')).length;
        const issues: string[] = (pr.closingIssuesReferences ?? []).map((issue: { url?: string }) => issue.url).filter(Boolean);
        return { state: pr.state, draft: Boolean(pr.isDraft), review: pr.reviewDecision ?? '', failing, pending, url: pr.url, issues };
      } catch {
        return undefined; // no gh, no network, no access: say nothing rather than guess
      }
    },
    stacks: async () =>
      (existsSync(root) ? readdirSync(root) : []).map((org) => join(root, org, 'stack.md')).filter((file) => existsSync(file))
        .map((file) => readFileSync(file, 'utf8')),
  });
  contexts.set(tab.pane, { at: Date.now(), cwd: tab.cwd, context: found });
  return found;
}

const claude = (system: string, prompt: string) =>
  run([CLAUDE, '-p', '--model', MODEL, '--tools', '', '--no-session-persistence', '--strict-mcp-config', '--setting-sources', '', '--system-prompt', system],
    prompt, 90_000);

/** A progress update drafted from the tab's summaries since the last one; the owner edits it before posting. */
async function draft(tab: Tab, context: Context, news: Post[]): Promise<string> {
  if (!news.length) return '';
  const target = context.issues?.[0] ?? context.pr?.url ?? '';
  return (await claude(UPDATE_SYSTEM, updatePrompt({ tab: tab.name, why: context.why, target, posts: news.slice(0, 40) }))).trim();
}

/** Comments on an issue or pull request as the Mac's gh user; gives the new comment's address. */
async function comment(target: string, text: string): Promise<string> {
  const kind = /\/pull\/\d+$/.test(target) ? 'pr' : 'issue';
  return (await run(['gh', kind, 'comment', target, '--body-file', '-'], text, 30_000)).trim().split('\n').pop() ?? target;
}

/** An org's picture, kept in avatars/ under the state directory; the file's age is the picture's. */
function avatar(org: string): Promise<Uint8Array | undefined> {
  const file = path(`avatars/${org}.png`);
  return cachedAvatar(org, {
    now: Date.now,
    read: async () => (existsSync(file) ? { at: statSync(file).mtimeMs, png: new Uint8Array(readFileSync(file)) } : undefined),
    write: async (png) => {
      mkdirSync(path('avatars'), { recursive: true, mode: 0o700 });
      writePrivate(`avatars/${org}.png`, png);
    },
    fetch: async (url) => {
      try {
        const reply = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(10_000) });
        const png = new Uint8Array(await reply.arrayBuffer());
        // A picture, and a small one (an org's is a PNG, a person's often a JPEG): nothing else.
        const type = reply.headers.get('content-type') ?? '';
        return reply.ok && /^image\/(png|jpeg)$/.test(type) && png.length < 512 * 1024 ? png : undefined;
      } catch {
        return undefined;
      }
    },
  });
}

/** The answer of `get`, kept a minute: the phone asks every few seconds, GitHub need not hear it. */
function minuteCache<T>(get: () => Promise<T>): () => Promise<T> {
  let kept: { at: number; value: Promise<T> } | undefined;
  return () => {
    if (!kept || Date.now() - kept.at > 60_000) kept = { at: Date.now(), value: get() };
    return kept.value;
  };
}

/** Asks the git-bug server, which answers from its own store; a failure here never reaches GitHub. */
async function gitBug(query: string, variables?: Record<string, string>) {
  const reply = await fetch(GITBUG, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(30_000),
  }).catch((error) => {
    throw new Error(`git-bug server not answering at ${GITBUG} (${error?.message ?? error}); is launchd's com.gilescope.git-bug-webui running?`);
  });
  const answer = await reply.json();
  if (answer?.errors?.length) throw new Error(`git-bug server at ${GITBUG}: ${answer.errors[0].message}`);
  return answer;
}

const prs = minuteCache(async (): Promise<Pr[]> => parseGitBug(await gitBug(GITBUG_QUERY)));
const prDetail = async (url: string) => {
  const variables = detailQuery(url);
  return variables && parseDetail(await gitBug(PR_DETAIL_QUERY, variables));
};

/** Each main tab's repo (origin's owner/name) and branch, to find the tab a pull request is worked on in. */
const checkouts = minuteCache(async (): Promise<Checkout[]> => {
  const found = await Promise.all(tabs().map(async (tab) => {
    const git = (...args: string[]) => run(['git', '-C', tab.cwd, ...args]).then((out) => out.trim(), () => '');
    const [origin, branch] = await Promise.all([git('remote', 'get-url', 'origin'), git('branch', '--show-current')]);
    const repo = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(origin)?.[1];
    return repo && branch ? [{ pane: tab.pane, repo, branch }] : [];
  }));
  return found.flat();
});

async function serve() {
  const { token, localToken, cert, key } = await identity();
  const parent = parentPid(process.argv.slice(2));
  const posts = existsSync(path('posts.json')) ? Posts.from(readFileSync(path('posts.json'), 'utf8')) : new Posts();
  const save = () => writePrivate('posts.json', posts.dump());
  const verdicts = existsSync(path('verdicts.json')) ? Verdicts.from(readFileSync(path('verdicts.json'), 'utf8')) : new Verdicts();
  const updates = existsSync(path('updates.json')) ? Updates.from(readFileSync(path('updates.json'), 'utf8')) : new Updates();
  // Opt-in, per tab, from the phone. Kept in memory only: a restarted bridge reads nothing
  // until asked again (pane numbers are also reused, so a saved choice could hit another tab).
  const watched = new Set<number>();
  // An opt-in should not sit for two minutes: it ends the wait between looks, or, if a look
  // is under way, asks for another straight after.
  let again = false;
  let wake = () => {};

  const api = {
    token, tabs, posts, send, now: Date.now,
    avatar, prs, prDetail, verdicts, checkouts,
    screen: (pane: number, lines: number) => run(wez('get-text', '--pane-id', String(pane), '--start-line', String(-lines))),
    watched: (pane: number) => watched.has(pane),
    watch: (pane: number, on: boolean) => {
      if (on) watched.add(pane);
      else watched.delete(pane);
      again = true;
      wake();
    },
  };
  const asked = async (request: Request) => {
    const url = new URL(request.url);
    return {
      method: request.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      host: request.headers.get('host'),
      auth: request.headers.get('authorization'),
      body: request.method === 'POST' ? await request.text() : undefined,
    };
  };
  const failed = (error: unknown) => ({ status: 502, body: { error: String((error as Error)?.message ?? error) } });
  try {
    Bun.serve({
      hostname: BIND,
      port: PORT,
      tls: { cert, key },
      maxRequestBodySize: 16 * 1024,
      async fetch(request) {
        const reply = await handle(await asked(request), api).catch(failed);
        if (request.method === 'POST' && reply.status === 200) {
          save();
          writePrivate('verdicts.json', verdicts.dump());
        }
        if (reply.type) return new Response(reply.body as Uint8Array, { headers: { 'Content-Type': reply.type, 'Cache-Control': 'max-age=86400' } });
        return Response.json(reply.body, { status: reply.status });
      },
    });
    // Plain HTTP, and only on this Mac: a browser tab here cannot be made to trust the
    // bridge's own certificate. See local.ts for what it will and will not serve.
    Bun.serve({
      hostname: '127.0.0.1',
      port: LOCAL_PORT,
      maxRequestBodySize: 16 * 1024, // a progress update
      async fetch(request) {
        const page = readFileSync(join(import.meta.dir, 'page.html'), 'utf8');
        const local = { port: LOCAL_PORT, page, context, updates, draft, comment, api: { ...api, token: localToken } };
        const reply = await handleLocal(await asked(request), local).catch(failed);
        if (request.method === 'POST' && reply.status === 200) writePrivate('updates.json', updates.dump());
        const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
        if ('html' in reply) {
          const policy = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'";
          return new Response(reply.html, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': policy } });
        }
        return Response.json(reply.body, { status: reply.status, headers });
      },
    });
  } catch (error) {
    // One bridge per Mac: a second wezterm window, a config reload or a hand-started one bows out.
    if ((error as { code?: string })?.code === 'EADDRINUSE') {
      // Said only to a person: wezterm asks every minute, and its log should not fill with this.
      if (process.stdout.isTTY) console.log('tabfeed bridge: already running; leaving it to that one');
      process.exit(0);
    }
    throw error;
  }
  if (parent) {
    // Started by wezterm: stop listening on the network when wezterm has gone.
    setInterval(() => {
      try {
        process.kill(parent, 0);
      } catch {
        process.exit(0);
      }
    }, 3000);
  }
  // Announcements join the feed under the tab that said them. Read whole lines only, by
  // byte offset, so a multi-byte character is never split; a shrunk file was rotated.
  const journal = new Journal(lastAnnounced(posts.list(), Date.now()));
  let offset = 0;
  setInterval(() => {
    try {
      if (!existsSync(SAID) || statSync(SAID).size === offset) return;
      const bytes = readFileSync(SAID);
      if (bytes.length < offset) offset = 0;
      const end = bytes.lastIndexOf(0x0a) + 1;
      if (end <= offset) return;
      const said = journal.read(bytes.subarray(offset, end).toString('utf8'));
      offset = end;
      if (!said.length) return;
      const known = tabs();
      for (const s of said) posts.add(announcedPost(s, known));
      save();
    } catch (error) {
      console.error(`announcements from ${SAID}: ${error instanceof Error ? error.message : error}`);
    }
  }, 3000);
  console.log(`tabfeed bridge on ${BIND}:${PORT}; ${tabs().length} main tabs; none is read until the phone opts it in, then its session so far is summarised (looks every ${EVERY_MS / 1000}s)`);

  const look = watcher({
    watched: (pane) => watched.has(pane),
    tabs,
    read: (pane) => run(wez('get-text', '--pane-id', String(pane), '--start-line', '-200')),
    summarise: async (tab, news, soFar) =>
      parseVerdict(await claude(SYSTEM, summaryPrompt({ tab: tab.name, claude: tab.claude, text: news, soFar }))),
    post: (tab, verdict) => {
      posts.add({ pane: tab.pane, tab: tab.name, at: Date.now(), ...verdict });
      save();
    },
    minNews: MIN_NEWS,
    problem: (tab, error) => console.error(`tab ${tab.name} (pane ${tab.pane}): ${error instanceof Error ? error.message : error}`),
  });
  for (;;) {
    await look();
    if (!again) await Promise.race([Bun.sleep(EVERY_MS), new Promise<void>((resolve) => (wake = resolve))]);
    again = false;
  }
}

const command = process.argv[2] ?? 'serve';
if (command === 'serve') await serve();
else if (command === 'pair') await pair();
else if (command === 'page-url' && /^\d+$/.test(process.argv[3] ?? '')) console.log(pageUrl(LOCAL_PORT, Number(process.argv[3]), (await identity()).localToken));
else {
  console.error(`unknown command "${command}": expected serve, pair or page-url PANE`);
  process.exit(2);
}
