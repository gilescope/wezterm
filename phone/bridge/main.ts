#!/usr/bin/env bun
// The Mac side of Tabfeed: watches wezterm's main tabs, asks Claude for a short post when a
// tab has news, and serves the feed (and a way to type into a tab) to the phone.
//   bun main.ts serve   run the bridge
//   bun main.ts pair    show the QR code the phone scans
import { X509Certificate, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pairingLink } from './pairing';
import { Posts } from './posts';
import { handle } from './routes';
import { SYSTEM, parseVerdict, summaryPrompt } from './summarise';
import { type Tab, mainTabs } from './tabs';
import { watcher } from './watch';

const env = process.env;
const STATE = env.TABFEED_STATE ?? join(homedir(), '.local/state/wezterm/phone');
const TABS_FILE = env.TABFEED_TABS ?? join(homedir(), '.local/state/wezterm/window0-tabs.txt');
const PORT = Number(env.TABFEED_PORT ?? 8443);
const BIND = env.TABFEED_BIND ?? '0.0.0.0';
const EVERY_MS = Number(env.TABFEED_EVERY ?? 120) * 1000;
const MIN_NEWS = Number(env.TABFEED_MIN_NEWS ?? 80); // characters; less is a prompt or a spinner
const MODEL = env.TABFEED_MODEL ?? 'haiku';
const WEZTERM = env.TABFEED_WEZTERM ?? 'wezterm';
const CLAUDE = env.TABFEED_CLAUDE ?? join(homedir(), '.local/bin/claude');

const path = (name: string) => join(STATE, name);

function writePrivate(name: string, data: string) {
  const temp = path(`.${name}.tmp`);
  writeFileSync(temp, data, { mode: 0o600 });
  renameSync(temp, path(name)); // atomic: a crash never leaves half a file
}

async function run(cmd: string[], input?: string, timeoutMs = 15_000): Promise<string> {
  const child = Bun.spawn(cmd, { stdin: input === undefined ? 'ignore' : new Blob([input]), stdout: 'pipe', stderr: 'pipe', cwd: STATE });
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
  if (!existsSync(path('token'))) writePrivate('token', randomBytes(32).toString('base64url'));
  if (!existsSync(path('cert.pem')) || !existsSync(path('key.pem'))) {
    await run(['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
      '-days', '3650', '-subj', '/CN=tabfeed', '-keyout', path('key.pem'), '-out', path('cert.pem')]);
    chmodSync(path('key.pem'), 0o600);
  }
  const cert = readFileSync(path('cert.pem'), 'utf8');
  const pin = new X509Certificate(cert).fingerprint256.replaceAll(':', '').toLowerCase();
  return { token: readFileSync(path('token'), 'utf8').trim(), cert, key: readFileSync(path('key.pem'), 'utf8'), pin };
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

async function serve() {
  const { token, cert, key } = await identity();
  const posts = existsSync(path('posts.json')) ? Posts.from(readFileSync(path('posts.json'), 'utf8')) : new Posts();
  const save = () => writePrivate('posts.json', posts.dump());
  // Opt-in, per tab, from the phone. Kept in memory only: a restarted bridge reads nothing
  // until asked again (pane numbers are also reused, so a saved choice could hit another tab).
  const watched = new Set<number>();
  // An opt-in should not sit for two minutes: it ends the wait between looks, or, if a look
  // is under way, asks for another straight after.
  let again = false;
  let wake = () => {};

  Bun.serve({
    hostname: BIND,
    port: PORT,
    tls: { cert, key },
    maxRequestBodySize: 16 * 1024,
    async fetch(request) {
      const url = new URL(request.url);
      const reply = await handle(
        {
          method: request.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          auth: request.headers.get('authorization'),
          body: request.method === 'POST' ? await request.text() : undefined,
        },
        { token, tabs, posts, send, now: Date.now, watched: (pane) => watched.has(pane),
          watch: (pane, on) => {
            if (on) watched.add(pane);
            else watched.delete(pane);
            again = true;
            wake();
          } },
      ).catch((error) => ({ status: 502, body: { error: String(error?.message ?? error) } }));
      if (request.method === 'POST' && reply.status === 200) save();
      return Response.json(reply.body, { status: reply.status });
    },
  });
  console.log(`tabfeed bridge on ${BIND}:${PORT}; ${tabs().length} main tabs; none is read until the phone opts it in, then its session so far is summarised (looks every ${EVERY_MS / 1000}s)`);

  const look = watcher({
    watched: (pane) => watched.has(pane),
    tabs,
    read: (pane) => run(wez('get-text', '--pane-id', String(pane), '--start-line', '-200')),
    summarise: async (tab, news, soFar) =>
      parseVerdict(
        await run(
          [CLAUDE, '-p', '--model', MODEL, '--tools', '', '--no-session-persistence', '--strict-mcp-config',
            '--setting-sources', '', '--system-prompt', SYSTEM],
          summaryPrompt({ tab: tab.name, claude: tab.claude, text: news, soFar }),
          90_000,
        ),
      ),
    post: (tab, text, asks) => {
      posts.add({ pane: tab.pane, tab: tab.name, text, at: Date.now(), ...(asks && { asks }) });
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
else {
  console.error(`unknown command "${command}": expected serve or pair`);
  process.exit(2);
}
