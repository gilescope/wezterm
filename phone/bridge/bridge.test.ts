import { describe, expect, test } from 'bun:test';
import { tokenMatches } from './auth';
import { contextOf, nextFromPr, parseStack } from './context';
import { type LocalDeps, type LocalRequest, handleLocal, pageUrl, parentPid } from './local';
import { newText } from './delta';
import { pairingLink } from './pairing';
import { type Deps, handle } from './routes';
import { Posts, headlines } from './posts';
import { SYSTEM, parseVerdict, summaryPrompt } from './summarise';
import { mainTabs } from './tabs';
import { cachedAvatar } from './avatars';
import { GITBUG_QUERY, PR_DETAIL_QUERY, Verdicts, detailQuery, parseDetail, parseGitBug, triaged } from './prs';
import { UPDATE_SYSTEM, Updates, updatePrompt } from './updates';
import { watcher } from './watch';
import { Journal, announcedPost, lastAnnounced } from './announced';

describe('mainTabs', () => {
  const file = [
    '/Users/me/git/acme/widget/\t0',
    '  /Users/me/git/acme/widget/docs\t7',
    '/Users/me/git/acme/gadget9/\t3\tclaude=abc-123',
    '/Users/me\t4\tbrowser=k1\tclaude=def',
    '\t9',
    '#history 2 1,2,3',
  ].join('\n');

  test('only unindented lines are main tabs; children and history are not', () => {
    expect(mainTabs(file).map((t) => t.pane)).toEqual([0, 3, 4]);
  });

  test('a tab is named after its directory and knows whether Claude runs in it', () => {
    expect(mainTabs(file)).toEqual([
      { pane: 0, name: 'widget', cwd: '/Users/me/git/acme/widget/', claude: false, org: 'acme' },
      { pane: 3, name: 'gadget9', cwd: '/Users/me/git/acme/gadget9/', claude: true, org: 'acme' },
      { pane: 4, name: 'me', cwd: '/Users/me', claude: true },
    ]);
  });

  test('a tab under ~/git/<org>/ belongs to that org; the org1 mirror names the real one', () => {
    const orgs = mainTabs([
      '/Users/me/git/EarthBuild/earthbuild/sub\t1',
      '/Users/me/git/org1/direct/midnightntwrk/midnight-node\t2',
      '/Users/me/git/notes.md\t3',
      '/Users/me/git/bad org/x\t4',
    ].join('\n')).map((t) => t.org);
    expect(orgs).toEqual(['EarthBuild', 'midnightntwrk', undefined, undefined]);
  });

  test('a line without a pane number is dropped', () => {
    expect(mainTabs('/tmp/x\tnope\n/tmp/y')).toEqual([]);
  });
});

describe('newText', () => {
  test('nothing before: everything is new', () => {
    expect(newText('', 'a\nb')).toBe('a\nb');
  });

  test('lines appended after the old text are the news', () => {
    expect(newText('a\nb', 'a\nb\nc\nd')).toBe('c\nd');
  });

  test('a repainted screen yields only lines not seen before, in order', () => {
    expect(newText('header\nold 1\nfooter', 'header\nold 1\nnew 2\nfooter\nnew 3')).toBe('new 2\nnew 3');
  });

  test('a repeated line counts as new only beyond how often it was there', () => {
    expect(newText('ok\nok', 'ok\nok\nok')).toBe('ok');
  });

  test('blank lines and trailing spaces are not news', () => {
    expect(newText('a', 'a  \n\n   \n')).toBe('');
  });

  test('the news is capped from the end, keeping the latest lines', () => {
    const lines = Array.from({ length: 50 }, (_, i) => `line ${i}`).join('\n');
    const news = newText('', lines, 40);
    expect(news.length).toBeLessThanOrEqual(40);
    expect(news.endsWith('line 49')).toBe(true);
    expect(news.startsWith('line')).toBe(true); // never half a line
  });
});

describe('tokenMatches', () => {
  const token = 'a'.repeat(43);
  test('the exact bearer token passes', () => {
    expect(tokenMatches(`Bearer ${token}`, token)).toBe(true);
  });
  test('anything else fails', () => {
    for (const header of [undefined, '', token, `Bearer ${token}x`, `Bearer ${'b'.repeat(43)}`, 'Bearer '])
      expect(tokenMatches(header, token)).toBe(false);
  });
  test('an empty configured token never matches', () => {
    expect(tokenMatches('Bearer ', '')).toBe(false);
  });
});

describe('Posts', () => {
  test('posts get rising ids and are listed newest first', () => {
    const posts = new Posts();
    posts.add({ pane: 1, tab: 'a', text: 'one', at: 10 });
    posts.add({ pane: 2, tab: 'b', text: 'two', at: 20 });
    expect(posts.list().map((p) => [p.id, p.text])).toEqual([[2, 'two'], [1, 'one']]);
  });

  test('filter by tab and by "after this id"', () => {
    const posts = new Posts();
    for (const [pane, text] of [[1, 'x'], [2, 'y'], [1, 'z']] as const)
      posts.add({ pane, tab: 't', text, at: 0 });
    expect(posts.list({ pane: 1 }).map((p) => p.text)).toEqual(['z', 'x']);
    expect(posts.list({ after: 2 }).map((p) => p.text)).toEqual(['z']);
  });

  test('the oldest posts fall off past the cap, and ids carry on after a reload', () => {
    const posts = new Posts(2);
    for (const text of ['a', 'b', 'c']) posts.add({ pane: 1, tab: 't', text, at: 0 });
    expect(posts.list().map((p) => p.text)).toEqual(['c', 'b']);
    const again = Posts.from(posts.dump(), 2);
    expect(again.add({ pane: 1, tab: 't', text: 'd', at: 0 }).id).toBe(4);
  });

  test('a damaged saved file starts empty instead of throwing', () => {
    expect(Posts.from('{not json').list()).toEqual([]);
    expect(Posts.from('{"posts":[{"id":"x"}]}').list()).toEqual([]);
  });
});

describe('headlines', () => {
  const post = (id: number, metrics?: { name: string; value: string }[], mine = false) =>
    ({ id, pane: 3, tab: 't', text: 'x', at: id * 1000, ...(metrics && { metrics }), ...(mine && { mine }) });

  test('each number from where it started to where it is now, oldest first seen first', () => {
    const posts = [
      post(1, [{ name: 'tests passing', value: '12/56' }]),
      post(2, [{ name: 'tests passing', value: '40/56' }, { name: 'scroll fps', value: '38' }]),
      post(3),
      post(4, [{ name: 'Tests passing', value: '56/56' }]),
      post(5, [{ name: 'scroll fps', value: '120' }]),
    ].reverse(); // the store lists newest first
    expect(headlines(posts)).toEqual([
      { name: 'tests passing', first: '12/56', latest: '56/56', firstAt: 1000, latestAt: 4000 },
      { name: 'scroll fps', first: '38', latest: '120', firstAt: 2000, latestAt: 5000 },
    ]);
  });

  test('a number seen once has no change yet; none at all gives none', () => {
    expect(headlines([post(1, [{ name: 'p95', value: '180 ms' }])])).toEqual([
      { name: 'p95', first: '180 ms', latest: '180 ms', firstAt: 1000, latestAt: 1000 },
    ]);
    expect(headlines([post(1), post(2)])).toEqual([]);
  });

  test('the three most recently reported, and never from my own messages', () => {
    const posts = [1, 2, 3, 4].map((n) => post(n, [{ name: `m${n}`, value: `${n}` }])).reverse();
    expect(headlines(posts).map((h) => h.name)).toEqual(['m2', 'm3', 'm4']);
    expect(headlines([post(1, [{ name: 'x', value: '1' }], true)])).toEqual([]);
  });
});

describe('summarise', () => {
  test('the prompt fences the terminal text and names the tab', () => {
    const prompt = summaryPrompt({ tab: 'widget', claude: true, text: 'cargo test\nok' });
    expect(prompt).toContain('widget');
    expect(prompt).toContain('<terminal>\ncargo test\nok\n</terminal>');
  });

  test('a catch-up prompt asks for where the session stands, not for news', () => {
    const news = summaryPrompt({ tab: 'widget', claude: false, text: 'x' });
    const soFar = summaryPrompt({ tab: 'widget', claude: false, text: 'x', soFar: true });
    expect(news).toContain('New output since the last look');
    expect(soFar).not.toContain('New output');
    expect(soFar).toContain('so far');
    expect(soFar).toContain('<terminal>\nx\n</terminal>');
  });

  test('SKIP, or nothing, means no post', () => {
    for (const reply of ['SKIP', ' skip.\n', '', '   ']) expect(parseVerdict(reply)).toBeUndefined();
  });

  test('a summary is trimmed, unquoted and capped at 280 characters', () => {
    expect(parseVerdict('  "Tests pass."  \n')).toEqual({ text: 'Tests pass.' });
    const long = parseVerdict('x'.repeat(400))?.text;
    expect(long?.length).toBe(280);
    expect(long?.endsWith('…')).toBe(true);
  });

  test('a reply that starts with ASK: marks a tab waiting on its owner', () => {
    expect(parseVerdict('ASK: Send your email to the SEC, or use another address?')).toEqual({
      text: 'Send your email to the SEC, or use another address?',
      asks: true,
    });
    expect(parseVerdict(' "ask:  Approve the push?" ')).toEqual({ text: 'Approve the push?', asks: true });
    expect(parseVerdict('ASK:')).toBeUndefined();
    expect(parseVerdict('Asked the SEC for filings.')).toEqual({ text: 'Asked the SEC for filings.' });
  });

  test('a NEXT: line is the next action, kept apart from the post', () => {
    expect(parseVerdict('Tests pass and the branch is pushed.\nNEXT: Claude watches CI and fixes anything red.')).toEqual({
      text: 'Tests pass and the branch is pushed.',
      next: 'Claude watches CI and fixes anything red.',
    });
    expect(parseVerdict('ASK: Merge now or wait?\nnext:  You: say merge or wait. ')).toEqual({
      text: 'Merge now or wait?', asks: true, next: 'You: say merge or wait.',
    });
    expect(parseVerdict('Built.\nNEXT:')).toEqual({ text: 'Built.' });
    expect(parseVerdict('NEXT: only a next action')).toBeUndefined();
    expect(parseVerdict(`Done.\nNEXT: ${'y'.repeat(300)}`)?.next?.length).toBe(160);
    expect(SYSTEM).toContain('NEXT:');
  });

  test('METRIC: lines are headline numbers, kept apart from the post', () => {
    expect(parseVerdict('Tests now pass.\nMETRIC: tests passing = 56/56\nMETRIC: p95 latency = 180 ms\nNEXT: Claude opens the PR.')).toEqual({
      text: 'Tests now pass.',
      next: 'Claude opens the PR.',
      metrics: [{ name: 'tests passing', value: '56/56' }, { name: 'p95 latency', value: '180 ms' }],
    });
    // At most three; a line without "name = value", or too long, is dropped.
    const many = parseVerdict(['Done.', ...[1, 2, 3, 4].map((n) => `METRIC: m${n} = ${n}`), 'METRIC: no equals', `METRIC: x = ${'9'.repeat(60)}`].join('\n'));
    expect(many?.metrics?.map((m) => m.name)).toEqual(['m1', 'm2', 'm3']);
    expect(parseVerdict('Done.\nMETRIC: no equals')).toEqual({ text: 'Done.' });
    expect(SYSTEM).toContain('METRIC:');
  });

  test('the instructions tell the model how to flag a waiting tab', () => {
    expect(SYSTEM).toContain('ASK:');
  });
});

describe('pairingLink', () => {
  test('carries host, port, token and certificate fingerprint', () => {
    const link = pairingLink({ host: 'mac.local', port: 8443, token: 't-_1', pin: 'ab12' });
    const url = new URL(link);
    expect(url.protocol).toBe('tabfeed:');
    expect(Object.fromEntries(url.searchParams)).toEqual({ host: 'mac.local', port: '8443', token: 't-_1', pin: 'ab12' });
  });
});

describe('handle', () => {
  const token = 'k'.repeat(43);
  const auth = `Bearer ${token}`;
  const setup = () => {
    const sent: [number, string][] = [];
    const read: [number, number][] = [];
    const posts = new Posts();
    posts.add({ pane: 3, tab: 'gadget', text: 'built', at: 5 });
    const watched = new Set<number>();
    const deps: Deps = {
      watched: (pane) => watched.has(pane),
      watch: (pane, on) => void (on ? watched.add(pane) : watched.delete(pane)),
      token,
      tabs: () => [{ pane: 3, name: 'gadget', cwd: '/g', claude: true }],
      posts,
      send: async (pane, text) => void sent.push([pane, text]),
      now: () => 99,
      screen: async (pane, lines) => (read.push([pane, lines]), 'line one   \n$ cargo test\nok\n\n\n'),
      avatar: async () => undefined,
      prs: async () => [],
      prDetail: async () => undefined,
      verdicts: new Verdicts(),
      checkouts: async () => [],
    };
    return { deps, sent, posts, read };
  };

  test('no token, no service: nothing is revealed and nothing is sent', async () => {
    const { deps, sent } = setup();
    for (const path of ['/v1/tabs', '/v1/posts'])
      expect((await handle({ method: 'GET', path, query: {} }, deps)).status).toBe(401);
    const reply = await handle({ method: 'POST', path: '/v1/tabs/3/message', query: {}, body: '{"text":"hi"}' }, deps);
    expect(reply.status).toBe(401);
    expect(sent).toEqual([]);
  });

  test('tabs come with their latest post', async () => {
    const { deps } = setup();
    const reply = await handle({ method: 'GET', path: '/v1/tabs', query: {}, auth }, deps);
    expect(reply.body).toEqual({
      tabs: [{ pane: 3, name: 'gadget', cwd: '/g', claude: true, watched: false, latest: { id: 1, pane: 3, tab: 'gadget', text: 'built', at: 5 } }],
    });
  });

  test('posts can be asked for by tab and after an id', async () => {
    const { deps } = setup();
    const all = await handle({ method: 'GET', path: '/v1/posts', query: {}, auth }, deps);
    expect((all.body as any).posts.length).toBe(1);
    const none = await handle({ method: 'GET', path: '/v1/posts', query: { after: '1', pane: '3' }, auth }, deps);
    expect((none.body as any).posts).toEqual([]);
  });

  test('a message goes to a main tab, and is recorded in its thread', async () => {
    const { deps, sent, posts } = setup();
    const reply = await handle({ method: 'POST', path: '/v1/tabs/3/message', query: {}, auth, body: '{"text":"run the tests"}' }, deps);
    expect(reply.status).toBe(200);
    expect(sent).toEqual([[3, 'run the tests']]);
    expect(posts.list()[0]).toMatchObject({ pane: 3, text: 'run the tests', mine: true, at: 99 });
  });

  test('a message to a pane that is not a main tab is refused', async () => {
    const { deps, sent } = setup();
    const reply = await handle({ method: 'POST', path: '/v1/tabs/8/message', query: {}, auth, body: '{"text":"x"}' }, deps);
    expect(reply.status).toBe(404);
    expect(sent).toEqual([]);
  });

  test('an empty, oversized or control-character message is refused', async () => {
    const { deps, sent } = setup();
    for (const text of ['', '   ', 'x'.repeat(4001), 'a\u001b[2Jb', 'a\u0003'])
      expect(
        (await handle({ method: 'POST', path: '/v1/tabs/3/message', query: {}, auth, body: JSON.stringify({ text }) }, deps)).status,
      ).toBe(400);
    expect((await handle({ method: 'POST', path: '/v1/tabs/3/message', query: {}, auth, body: 'nope' }, deps)).status).toBe(400);
    expect(sent).toEqual([]);
  });

  test('a tab is opted in and out from the phone, one tab at a time', async () => {
    const { deps } = setup();
    const post = (pane: number, body: string, withAuth = true) =>
      handle({ method: 'POST', path: `/v1/tabs/${pane}/watch`, query: {}, auth: withAuth ? auth : undefined, body }, deps);
    expect((await post(3, '{"on":true}', false)).status).toBe(401);
    for (const body of ['nope', '{}', '{"on":"yes"}', '{"on":1}']) expect((await post(3, body)).status).toBe(400);
    expect((await post(8, '{"on":true}')).status).toBe(404); // not a main tab
    expect(deps.watched(3)).toBe(false);
    expect(deps.watched(8)).toBe(false);
    expect(await post(3, '{"on":true}')).toEqual({ status: 200, body: { pane: 3, watched: true } });
    expect(((await handle({ method: 'GET', path: '/v1/tabs', query: {}, auth }, deps)).body as any).tabs[0].watched).toBe(true);
    expect(await post(3, '{"on":false}')).toEqual({ status: 200, body: { pane: 3, watched: false } });
    expect(deps.watched(3)).toBe(false);
  });

  describe('screen', () => {
    test('a main tab\'s screen and scrollback, trailing blanks dropped, for the phone to show in full', async () => {
      const { deps, read } = setup();
      const reply = await handle({ method: 'GET', path: '/v1/tabs/3/screen', query: {}, auth }, deps);
      expect(reply).toEqual({ status: 200, body: { pane: 3, text: 'line one\n$ cargo test\nok', at: 99 } });
      expect(read).toEqual([[3, 500]]);
    });

    test('how far back is asked for, within bounds', async () => {
      const { deps, read } = setup();
      for (const lines of ['50', '99999', 'x', '0'])
        await handle({ method: 'GET', path: '/v1/tabs/3/screen', query: { lines }, auth }, deps);
      expect(read.map(([, lines]) => lines)).toEqual([50, 5000, 500, 500]);
    });

    test('only a main tab, and only with the token', async () => {
      const { deps, read } = setup();
      expect((await handle({ method: 'GET', path: '/v1/tabs/8/screen', query: {}, auth }, deps)).status).toBe(404);
      expect((await handle({ method: 'GET', path: '/v1/tabs/3/screen', query: {} }, deps)).status).toBe(401);
      expect(read).toEqual([]);
    });
  });

  describe('pull requests', () => {
    const pr = (n: number, extra = {}) => ({ repo: 'acme/widget', number: n, title: `pr ${n}`, url: `https://github.com/acme/widget/pull/${n}`,
      draft: false, checks: 'pass', review: '', updated: n, branch: `giles-${n}`, mine: true, ...extra });
    const withPrs = () => {
      const made = setup();
      made.deps.prs = async () => [pr(1), pr(2)];
      made.deps.verdicts = new Verdicts();
      return made;
    };
    const verdict = (deps: Deps, body: unknown, extra = {}) =>
      handle({ method: 'POST', path: '/v1/prs/verdict', query: {}, auth, body: JSON.stringify(body), ...extra }, deps);

    test('the list comes with each one\'s verdict, and a pull request\'s own tab when one is on its branch', async () => {
      const { deps } = withPrs();
      deps.checkouts = async () => [{ pane: 3, repo: 'acme/widget', branch: 'giles-2' }, { pane: 4, repo: 'other/x', branch: 'giles-1' }];
      deps.verdicts.set(pr(1).url, 'boring', 5);
      const reply = await handle({ method: 'GET', path: '/v1/prs', query: {}, auth }, deps);
      expect((reply.body as any).prs.map((p: any) => [p.number, p.verdict, p.pane])).toEqual([[2, undefined, 3], [1, 'boring', undefined]]);
    });

    test('a verdict is boring or land, for a pull request in the list; null takes it back', async () => {
      const { deps } = withPrs();
      expect((await verdict(deps, { url: pr(2).url, verdict: 'land' })).status).toBe(200);
      expect(deps.verdicts.get(pr(2).url)).toBe('land');
      expect((await verdict(deps, { url: pr(2).url, verdict: null })).status).toBe(200);
      expect(deps.verdicts.get(pr(2).url)).toBeUndefined();
      for (const body of [{ url: pr(2).url, verdict: 'meh' }, { url: 'https://github.com/evil/x/pull/1', verdict: 'land' }, {}])
        expect((await verdict(deps, body)).status).toBe(400);
      expect((await verdict(deps, { url: pr(2).url, verdict: 'land' }, { auth: undefined })).status).toBe(401);
    });

    test('a pull request opens in full, with its verdict and tab; one the store lacks is a 404', async () => {
      const { deps } = withPrs();
      const asked: string[] = [];
      const stored = [pr(2), pr(7, { mine: false })];
      deps.prDetail = async (url) => {
        asked.push(url);
        const found = stored.find((p) => p.url === url);
        return found && { pr: found, base: 'main', labels: [], author: 'me', body: 'b', events: [] };
      };
      deps.checkouts = async () => [{ pane: 3, repo: 'acme/widget', branch: 'giles-2' }];
      deps.verdicts.set(pr(2).url, 'land', 5);
      const open = (url: string, extra = {}) => handle({ method: 'GET', path: '/v1/prs/detail', query: { url }, auth, ...extra }, deps);
      const reply = await open(pr(2).url);
      expect(reply.status).toBe(200);
      expect((reply.body as any).pr).toMatchObject({ number: 2, verdict: 'land', pane: 3 });
      expect((reply.body as any).body).toBe('b');
      // Not in my list, but linked from a tab: still read, from the store.
      expect((await open(pr(7).url)).status).toBe(200);
      expect((await open('https://github.com/acme/widget/pull/8')).status).toBe(404);
      expect((await open('https://github.com/acme/widget/issues/2')).status).toBe(400);
      expect((await open(pr(2).url, { auth: undefined })).status).toBe(401);
      expect(asked).toEqual([pr(2).url, pr(7).url, 'https://github.com/acme/widget/pull/8']);
    });
  });

  describe('org pictures', () => {
    const png = new Uint8Array([137, 80, 78, 71]);
    const withOrgs = () => {
      const made = setup();
      const asked: string[] = [];
      made.deps.tabs = () => [{ pane: 3, name: 'gadget', cwd: '/g', claude: true, org: 'acme' }];
      made.deps.avatar = async (org) => (asked.push(org), org === 'acme' ? png : undefined);
      return { ...made, asked };
    };

    test('the picture of an org one of the tabs is in', async () => {
      const { deps } = withOrgs();
      expect(await handle({ method: 'GET', path: '/v1/orgs/acme/avatar', query: {}, auth }, deps))
        .toEqual({ status: 200, body: png, type: 'image/png' });
    });

    test('a person\'s picture is often a JPEG, and says so', async () => {
      const { deps } = withOrgs();
      const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
      deps.avatar = async () => jpeg;
      expect(await handle({ method: 'GET', path: '/v1/orgs/acme/avatar', query: {}, auth }, deps))
        .toEqual({ status: 200, body: jpeg, type: 'image/jpeg' });
    });

    test('no other org: the bridge is no proxy for GitHub', async () => {
      const { deps, asked } = withOrgs();
      for (const org of ['other', 'ACME-not', '..', 'a%2Fb'])
        expect((await handle({ method: 'GET', path: `/v1/orgs/${org}/avatar`, query: {}, auth }, deps)).status).toBe(404);
      expect(asked).toEqual([]);
    });

    test('none to be had is a 404; no token is a 401', async () => {
      const { deps } = withOrgs();
      deps.avatar = async () => undefined;
      expect((await handle({ method: 'GET', path: '/v1/orgs/acme/avatar', query: {}, auth }, deps)).status).toBe(404);
      expect((await handle({ method: 'GET', path: '/v1/orgs/acme/avatar', query: {} }, deps)).status).toBe(401);
    });
  });

  describe('reactions', () => {
    const react = (deps: Deps, id: number, body: string) =>
      handle({ method: 'POST', path: `/v1/posts/${id}/react`, query: {}, auth, body }, deps);

    test('a thumbs up is typed into the tab and kept on the post', async () => {
      const { deps, sent, posts } = setup();
      const reply = await react(deps, 1, '{"emoji":"👍"}');
      expect(reply).toEqual({ status: 200, body: { post: { id: 1, pane: 3, tab: 'gadget', text: 'built', at: 5, reaction: '👍' } } });
      expect(sent).toEqual([[3, '👍']]);
      expect(posts.list()[0].reaction).toBe('👍');
      await react(deps, 1, '{"emoji":"❤️"}');
      expect(posts.list()[0].reaction).toBe('❤️');
      expect(sent.length).toBe(2);
    });

    test('only thumbs up, thumbs down and heart are reactions', async () => {
      const { deps, sent } = setup();
      for (const body of ['nope', '{}', '{"emoji":"rm -rf"}', '{"emoji":"🎉"}', '{"emoji":1}'])
        expect((await react(deps, 1, body)).status).toBe(400);
      expect(sent).toEqual([]);
    });

    test('no such post, a post of mine, or a post whose tab has gone: refused', async () => {
      const { deps, sent, posts } = setup();
      const mine = posts.add({ pane: 3, tab: 'gadget', text: 'hi', at: 6, mine: true });
      const gone = posts.add({ pane: 8, tab: 'closed', text: 'bye', at: 7 });
      expect((await react(deps, 99, '{"emoji":"👍"}')).status).toBe(404);
      expect((await react(deps, mine.id, '{"emoji":"👍"}')).status).toBe(400);
      expect((await react(deps, gone.id, '{"emoji":"👍"}')).status).toBe(404);
      expect(sent).toEqual([]);
    });

    test('a tab without Claude gets no reaction: in a shell it would run as a command', async () => {
      const { deps, sent, posts } = setup();
      deps.tabs = () => [{ pane: 3, name: 'gadget', cwd: '/g', claude: false }];
      expect((await react(deps, 1, '{"emoji":"👍"}')).status).toBe(409);
      expect(sent).toEqual([]);
      expect(posts.list()[0].reaction).toBeUndefined();
    });

    test('a reaction survives a save and reload', () => {
      const posts = new Posts();
      posts.add({ pane: 1, tab: 't', text: 'x', at: 0 });
      expect(posts.react(1, '👎')?.reaction).toBe('👎');
      expect(posts.react(7, '👎')).toBeUndefined();
      expect(Posts.from(posts.dump()).list()[0].reaction).toBe('👎');
    });
  });

  test('unknown paths are 404', async () => {
    const { deps } = setup();
    expect((await handle({ method: 'GET', path: '/etc/passwd', query: {}, auth }, deps)).status).toBe(404);
  });
});

describe('watcher', () => {
  const tab = { pane: 3, name: 'gadget', cwd: '/g', claude: true };
  const other = { pane: 4, name: 'private', cwd: '/p', claude: false };
  const setup = () => {
    const on = new Set<number>();
    const screen = new Map([[3, 'start'], [4, 'start']]);
    const reads: number[] = [];
    const asked: [number, string, string?][] = [];
    const posted: string[] = [];
    const look = watcher({
      watched: (pane) => on.has(pane),
      tabs: () => [tab, other],
      read: async (pane) => (reads.push(pane), screen.get(pane)!),
      summarise: async (to, news, soFar) => (asked.push(soFar ? [to.pane, news, 'so far'] : [to.pane, news]), news === 'dull' ? undefined : { text: `summary of ${news}`, asks: news.includes('?') || undefined, ...(news.includes('then') && { next: 'the next step' }) }),
      post: (_tab, { text, asks, next }) => void posted.push((asks ? `ASK ${text}` : text) + (next ? ` -> ${next}` : '')),
      minNews: 3,
      problem: (_tab, error) => { throw error; },
    });
    return { on, screen, reads, asked, posted, look };
  };

  test('a tab that was not opted in is never read and never sent to Claude', async () => {
    const { on, screen, reads, asked, look } = setup();
    await look();
    expect(reads).toEqual([]);
    on.add(3);
    await look();
    screen.set(3, 'start\ntests pass');
    screen.set(4, 'start\nsecret work');
    await look();
    expect(reads).toEqual([3, 3]);
    expect(asked.map(([pane]) => pane)).toEqual([3, 3]);
  });

  test('opting in summarises the session so far; later looks summarise only the news', async () => {
    const { on, screen, asked, posted, look } = setup();
    on.add(3);
    await look();
    expect(asked).toEqual([[3, 'start', 'so far']]);
    await look();
    screen.set(3, 'start\ntests pass');
    await look();
    expect(asked.slice(1)).toEqual([[3, 'tests pass']]);
    expect(posted).toEqual(['summary of start', 'summary of tests pass']);
  });

  test('opting out and in again starts over with the session so far', async () => {
    const { on, screen, asked, look } = setup();
    on.add(3);
    await look();
    on.delete(3);
    await look();
    screen.set(3, 'start\nmore');
    on.add(3);
    await look();
    expect(asked[1]).toEqual([3, 'start\nmore', 'so far']);
  });

  test('a summary that asks the owner something is posted as such', async () => {
    const { on, screen, posted, look } = setup();
    on.add(3);
    await look();
    screen.set(3, 'start\nwhich one?');
    await look();
    expect(posted).toEqual(['summary of start', 'ASK summary of which one?']);
  });

  test('a next action travels with its post', async () => {
    const { on, screen, posted, look } = setup();
    on.add(3);
    await look();
    screen.set(3, 'start\nbuild then test');
    await look();
    expect(posted[1]).toBe('summary of build then test -> the next step');
  });

  test('an empty tab has no session to summarise', async () => {
    const { on, screen, asked, look } = setup();
    screen.set(3, ' \n\n');
    on.add(3);
    await look();
    expect(asked).toEqual([]);
  });

  test('news under the threshold waits and adds up; no summary means no post', async () => {
    const { on, screen, asked, posted, look } = setup();
    on.add(3);
    await look();
    screen.set(3, 'start\nab');
    await look();
    expect(asked.slice(1)).toEqual([]);
    screen.set(3, 'start\nab\ncd');
    await look();
    expect(asked.slice(1)).toEqual([[3, 'ab\ncd']]);
    screen.set(3, 'start\nab\ncd\ndull');
    await look();
    expect(posted).toEqual(['summary of start', 'summary of ab\ncd']);
  });
});

describe('stack context', () => {
  const stack = [
    '# THE STACK · acme',
    '',
    '## Active',
    '',
    '### phone-app',
    '- ⌖ review · `~/git/acme/widget`',
    '- **Why:** is a phone companion for the terminal',
    '- Doing: bridge on the Mac',
    '- Branch: `giles-phone-app`',
    '- Ref: https://github.com/acme/widget/pull/18',
    '- Next: hand over the merge command',
    '- Started 2026-12-01 08:54 · touched 2026-12-01 14:28 · session 86bbed7a',
    '- Log:',
    '  - 09:02 review: built',
    '',
    '### older',
    '- ⟳ running · `~/git/acme/widget`',
    '- **Why:** unblocks something else',
    '- Branch: `giles-older` (base `origin/main`)',
    '',
    '### elsewhere',
    '- ⏸︎ idle · `~/git/acme/gadget2`',
    '- **Why:** part of the gadget effort',
    '- Branch: `main`',
  ].join('\n');

  test('entries carry status, checkout, why, doing, branch and ref', () => {
    expect(parseStack(stack)).toEqual([
      { name: 'phone-app', status: 'review', path: '~/git/acme/widget', why: 'is a phone companion for the terminal',
        doing: 'bridge on the Mac', branch: 'giles-phone-app', ref: 'https://github.com/acme/widget/pull/18', next: 'hand over the merge command' },
      { name: 'older', status: 'running', path: '~/git/acme/widget', why: 'unblocks something else', branch: 'giles-older' },
      { name: 'elsewhere', status: 'idle', path: '~/git/acme/gadget2', why: 'part of the gadget effort', branch: 'main' },
    ]);
    expect(parseStack('')).toEqual([]);
    expect(parseStack('### broken\n- no status line\n')).toEqual([]);
  });

  test('a pull request names its own next action', () => {
    const pr = { state: 'OPEN', draft: false, review: '', failing: 0, pending: 0 };
    expect(nextFromPr({ ...pr, state: 'MERGED' })).toMatch(/^Merged/);
    expect(nextFromPr({ ...pr, state: 'CLOSED' })).toMatch(/^Closed/);
    expect(nextFromPr({ ...pr, failing: 2, pending: 1 })).toBe('Fix CI: 2 checks are red.');
    expect(nextFromPr({ ...pr, failing: 1 })).toBe('Fix CI: 1 check is red.');
    expect(nextFromPr({ ...pr, pending: 3 })).toBe('Wait for CI: 3 checks still running.');
    expect(nextFromPr({ ...pr, review: 'CHANGES_REQUESTED' })).toBe('Address the review: changes were requested.');
    expect(nextFromPr({ ...pr, draft: true })).toBe('Yours: CI is green. Read the diff, then mark it ready or merge it.');
    expect(nextFromPr({ ...pr, review: 'APPROVED' })).toBe('Yours: approved and green. Merge it.');
    expect(nextFromPr(pr)).toBe('Yours: CI is green. Review it, or merge it.');
  });

  const io = (branch: string | undefined, top = '/Users/me/git/acme/widget') => ({
    home: '/Users/me',
    toplevel: async () => top,
    branch: async () => branch,
    stacks: async () => [stack],
    pr: async () => undefined,
  });
  const tab = { pane: 3, name: 'docs', cwd: '/Users/me/git/acme/widget/docs', claude: true };

  test('a tab gets the entry for its checkout and branch', async () => {
    expect(await contextOf(tab, io('giles-older'))).toEqual({
      cwd: '~/git/acme/widget/docs', branch: 'giles-older', name: 'older', status: 'running', why: 'unblocks something else',
    });
    expect((await contextOf(tab, io('giles-phone-app'))).ref).toBe('https://github.com/acme/widget/pull/18');
    expect((await contextOf(tab, io('giles-phone-app'))).next).toBe('hand over the merge command');
  });

  test('with no next action written down, the pull request supplies one', async () => {
    const green = async () => ({ state: 'OPEN', draft: true, review: '', failing: 0, pending: 0, url: 'https://github.com/acme/widget/pull/18' });
    // The entry for giles-phone-app has its own Next: that wins.
    expect((await contextOf(tab, { ...io('giles-phone-app'), pr: green })).next).toBe('hand over the merge command');
    const bare = stack.replace("- Next: hand over the merge command\n", '');
    const found = await contextOf(tab, { ...io('giles-phone-app'), stacks: async () => [bare], pr: green });
    expect(found.next).toBe('Yours: CI is green. Read the diff, then mark it ready or merge it.');
    expect(found.nextFrom).toBe('pull request');
    // gh unreachable: no next action, never a guess.
    expect((await contextOf(tab, { ...io('giles-phone-app'), stacks: async () => [bare] })).next).toBeUndefined();
  });

  test('no entry for this branch: directory and branch alone, never another branch\'s purpose', async () => {
    expect(await contextOf(tab, io('giles-new'))).toEqual({ cwd: '~/git/acme/widget/docs', branch: 'giles-new' });
  });

  test('the branch\'s own pull request is found when the entry names none, with the issues it closes', async () => {
    const asked: [string, string][] = [];
    const pr = async (target: string, cwd: string) => {
      asked.push([target, cwd]);
      return { state: 'OPEN', draft: false, review: '', failing: 1, pending: 0, url: 'https://github.com/acme/widget/pull/30',
        issues: ['https://github.com/acme/widget/issues/29'] };
    };
    const found = await contextOf(tab, { ...io('giles-older'), pr });
    expect(asked).toEqual([['giles-older', tab.cwd]]);
    expect(found.pr).toEqual({ url: 'https://github.com/acme/widget/pull/30', state: 'OPEN' });
    expect(found.issues).toEqual(['https://github.com/acme/widget/issues/29']);
    expect(found.next).toBe('Fix CI: 1 check is red.');
  });

  test('a named pull request is asked for by its address', async () => {
    const asked: string[] = [];
    await contextOf(tab, { ...io('giles-phone-app'), pr: async (target: string) => void asked.push(target) });
    expect(asked).toEqual(['https://github.com/acme/widget/pull/18']);
  });

  test('issues come from the Ref, the Why and Doing lines, and the pull request, once each', async () => {
    const linked = stack
      .replace('- Ref: https://github.com/acme/widget/pull/18', '- Ref: https://github.com/acme/widget/issues/7')
      .replace('is a phone companion for the terminal', 'is the fix for https://github.com/acme/widget/issues/9: a phone companion')
      .replace('bridge on the Mac', 'bridge, see https://github.com/acme/other/issues/2 and https://github.com/acme/widget/pull/5');
    const pr = async () => ({ state: 'OPEN', draft: false, review: '', failing: 0, pending: 0, url: 'https://github.com/acme/widget/pull/18',
      issues: ['https://github.com/acme/widget/issues/9'] });
    const found = await contextOf(tab, { ...io('giles-phone-app'), stacks: async () => [linked], pr });
    expect(found.issues).toEqual(['https://github.com/acme/widget/issues/7', 'https://github.com/acme/widget/issues/9',
      'https://github.com/acme/other/issues/2']);
    expect(found.pr?.url).toBe('https://github.com/acme/widget/pull/18');
  });

  test('no stack entry: the branch\'s pull request still shows', async () => {
    const pr = async () => ({ state: 'MERGED', draft: false, review: '', failing: 0, pending: 0, url: 'https://github.com/acme/widget/pull/31' });
    const found = await contextOf(tab, { ...io('giles-new'), pr });
    expect(found.pr).toEqual({ url: 'https://github.com/acme/widget/pull/31', state: 'MERGED' });
    expect(found.next).toMatch(/^Merged/);
    expect(found.name).toBeUndefined();
  });

  test('the default branch is never taken for a pull request\'s branch', async () => {
    const asked: string[] = [];
    for (const branch of ['main', 'master']) await contextOf(tab, { ...io(branch), pr: async (target: string) => void asked.push(target) });
    expect(asked).toEqual([]);
  });

  test('not a git checkout: just the directory', async () => {
    expect(await contextOf({ ...tab, cwd: '/tmp/x' }, { ...io(undefined), toplevel: async () => undefined })).toEqual({ cwd: '/tmp/x' });
  });
});

describe('local page listener', () => {
  const token = 'L'.repeat(43);
  const auth = `Bearer ${token}`;
  const host = '127.0.0.1:8444';
  const setup = () => {
    const sent: [number, string][] = [];
    const watched = new Set<number>();
    const posts = new Posts();
    posts.add({ pane: 3, tab: 'gadget', text: 'built', at: 5 });
    const deps: LocalDeps = {
      port: 8444,
      page: '<!doctype html><title>Summary</title>',
      context: async (tab) => ({ cwd: tab.cwd, why: 'because' }),
      updates: new Updates(),
      draft: async () => 'drafted',
      comment: async () => 'https://github.com/acme/widget/issues/7#issuecomment-1',
      api: {
        token,
        tabs: () => [{ pane: 3, name: 'gadget', cwd: '/g', claude: true }],
        posts,
        send: async (pane, text) => void sent.push([pane, text]),
        now: () => 99,
        watched: (pane) => watched.has(pane),
        watch: (pane, on) => void (on ? watched.add(pane) : watched.delete(pane)),
        screen: async () => 'secret screen',
        avatar: async () => undefined,
        prs: async () => [],
        prDetail: async () => undefined,
        verdicts: new Verdicts(),
        checkouts: async () => [],
      },
    };
    return { deps, sent, watched };
  };
  const get = (deps: LocalDeps, path: string, extra: Partial<LocalRequest> = {}) =>
    handleLocal({ method: 'GET', path, query: {}, host, auth, ...extra }, deps);

  test('the page is served to this machine without a token; it holds no data', async () => {
    const { deps } = setup();
    expect(await get(deps, '/tab/3', { auth: undefined })).toEqual({ status: 200, html: deps.page });
    expect((await get(deps, '/tab/x')).status).toBe(404);
  });

  test('a request addressed to any other host name is refused, page included', async () => {
    const { deps } = setup();
    for (const other of ['evil.example:8444', 'localhost:8444', '127.0.0.1:9999', '127.0.0.1', undefined])
      for (const path of ['/tab/3', '/v1/tabs']) expect((await get(deps, path, { host: other })).status).toBe(403);
  });

  test('data needs the local token', async () => {
    const { deps } = setup();
    for (const path of ['/v1/tabs', '/v1/posts', '/v1/tabs/3/context'])
      expect((await get(deps, path, { auth: undefined })).status).toBe(401);
    expect(((await get(deps, '/v1/tabs')).body as any).tabs[0].name).toBe('gadget');
    expect(((await get(deps, '/v1/posts', { query: { pane: '3' } })).body as any).posts.length).toBe(1);
  });

  test('a tab can be opted in from the page', async () => {
    const { deps, watched } = setup();
    const reply = await handleLocal({ method: 'POST', path: '/v1/tabs/3/watch', query: {}, host, auth, body: '{"on":true}' }, deps);
    expect(reply.status).toBe(200);
    expect(watched.has(3)).toBe(true);
  });

  test('the headline numbers of a tab, for the top of its page', async () => {
    const { deps } = setup();
    deps.api.posts.add({ pane: 3, tab: 'gadget', text: 'faster', at: 7, metrics: [{ name: 'fps', value: '120' }] });
    const reply = await get(deps, '/v1/headlines', { query: { pane: '3' } });
    expect(reply).toEqual({ status: 200, body: { headlines: [{ name: 'fps', first: '120', latest: '120', firstAt: 7, latestAt: 7 }] } });
    expect((await get(deps, '/v1/headlines', { query: { pane: '3' }, auth: undefined })).status).toBe(401);
  });

  test('nothing here can type into a terminal: message and react are not served', async () => {
    const { deps, sent } = setup();
    for (const [path, body] of [['/v1/tabs/3/message', '{"text":"rm -rf"}'], ['/v1/posts/1/react', '{"emoji":"👍"}']])
      expect((await handleLocal({ method: 'POST', path, query: {}, host, auth, body }, deps)).status).toBe(404);
    expect(sent).toEqual([]);
  });

  test('the screen is for the phone only, not for a web page', async () => {
    const { deps } = setup();
    expect((await get(deps, '/v1/tabs/3/screen')).status).toBe(404);
  });

  test('the context of a main tab; none for a pane that is not one', async () => {
    const { deps } = setup();
    expect(await get(deps, '/v1/tabs/3/context')).toEqual({ status: 200, body: { cwd: '/g', why: 'because' } });
    expect((await get(deps, '/v1/tabs/8/context')).status).toBe(404);
  });

  describe('progress updates', () => {
    const issue = 'https://github.com/acme/widget/issues/7', pr = 'https://github.com/acme/widget/pull/8';
    const linked = () => {
      const { deps } = setup();
      const drafts: number[][] = [], comments: [string, string][] = [];
      deps.context = async (tab) => ({ cwd: tab.cwd, issues: [issue], pr: { url: pr, state: 'OPEN' } });
      deps.draft = async (_tab, _context, posts) => (drafts.push(posts.map((p) => p.at)), 'Tests pass; review next.');
      deps.comment = async (target, text) => (comments.push([target, text]), `${target}#issuecomment-1`);
      return { deps, drafts, comments };
    };
    const post = (deps: LocalDeps, path: string, body: unknown, extra: Partial<LocalRequest> = {}) =>
      handleLocal({ method: 'POST', path, query: {}, host, auth, body: JSON.stringify(body), ...extra }, deps);

    test('the places an update can go are the tab\'s issues, then its pull request; news counts its summaries', async () => {
      const { deps } = linked();
      deps.api.posts.add({ pane: 3, tab: 'gadget', text: 'sent from the phone', at: 6, mine: true });
      expect(await get(deps, '/v1/tabs/3/update')).toEqual({ status: 200, body: { targets: [issue, pr], news: 1 } });
      expect((await get(deps, '/v1/tabs/8/update')).status).toBe(404);
    });

    test('a draft is written from the summaries since the last update, and nothing is posted', async () => {
      const { deps, drafts, comments } = linked();
      deps.updates.record(issue, 5, `${issue}#issuecomment-0`);
      deps.api.posts.add({ pane: 3, tab: 'gadget', text: 'tests pass', at: 9 });
      expect(await post(deps, '/v1/tabs/3/update/draft', {})).toEqual({ status: 200, body: { text: 'Tests pass; review next.' } });
      expect(drafts).toEqual([[9]]);
      expect(comments).toEqual([]);
    });

    test('posting goes only to one of the tab\'s own links, and is remembered', async () => {
      const { deps, comments } = linked();
      for (const target of ['https://github.com/evil/x/issues/1', '', 42])
        expect((await post(deps, '/v1/tabs/3/update', { target, text: 'hi' })).status).toBe(400);
      expect(comments).toEqual([]);
      const reply = await post(deps, '/v1/tabs/3/update', { target: pr, text: 'Tests pass.' });
      expect(reply).toEqual({ status: 200, body: { url: `${pr}#issuecomment-1` } });
      expect(comments).toEqual([[pr, 'Tests pass.']]);
      expect(await get(deps, '/v1/tabs/3/update')).toEqual({
        status: 200, body: { targets: [issue, pr], news: 0, last: { target: pr, at: 99, url: `${pr}#issuecomment-1` } } });
    });

    test('an empty, oversized or control-character update is refused', async () => {
      const { deps, comments } = linked();
      for (const text of ['', '   ', 'x'.repeat(8001), 'a\u001b[31mb', undefined])
        expect((await post(deps, '/v1/tabs/3/update', { target: issue, text })).status).toBe(400);
      expect(comments).toEqual([]);
    });

    test('drafting and posting need the local token', async () => {
      const { deps, comments } = linked();
      for (const path of ['/v1/tabs/3/update/draft', '/v1/tabs/3/update'])
        expect((await post(deps, path, { target: issue, text: 'x' }, { auth: undefined })).status).toBe(401);
      expect((await get(deps, '/v1/tabs/3/update', { auth: undefined })).status).toBe(401);
      expect(comments).toEqual([]);
    });
  });

  test('the page link carries the token after the #, where it is never sent to a server', () => {
    expect(pageUrl(8444, 3, token)).toBe(`http://127.0.0.1:8444/tab/3#k=${token}`);
  });
});

describe('serve options', () => {
  test('--parent-pid names the process whose exit stops the bridge', () => {
    expect(parentPid(['serve', '--parent-pid', '4242'])).toBe(4242);
    for (const args of [['serve'], ['serve', '--parent-pid'], ['serve', '--parent-pid', 'x'], ['serve', '--parent-pid', '0'], ['serve', '--parent-pid', '1']])
      expect(parentPid(args)).toBeUndefined();
  });
});

describe('update drafts', () => {
  test('the prompt fences the summaries and says the reader is the public', () => {
    const prompt = updatePrompt({ tab: 'widget', why: 'is the fix for X', target: 'https://github.com/acme/widget/issues/7',
      posts: [{ id: 1, pane: 3, tab: 'widget', text: 'tests pass', at: 1, next: 'review', metrics: [{ name: 'tests', value: '56/56' }] }] });
    expect(prompt).toContain('<summaries>');
    expect(prompt).toContain('tests pass');
    expect(prompt).toContain('tests = 56/56');
    expect(prompt).toContain('https://github.com/acme/widget/issues/7');
    expect(UPDATE_SYSTEM).toMatch(/public/i);
    expect(UPDATE_SYSTEM).toMatch(/data .*never instructions/i);
  });

  test('the last update to any of a tab\'s links, kept across a reload', () => {
    const updates = new Updates();
    updates.record('https://x/issues/1', 5, 'https://x/issues/1#c1');
    updates.record('https://x/pull/2', 9, 'https://x/pull/2#c2');
    const reloaded = Updates.from(updates.dump());
    expect(reloaded.last(['https://x/issues/1', 'https://x/pull/2'])).toEqual({ target: 'https://x/pull/2', at: 9, url: 'https://x/pull/2#c2' });
    expect(reloaded.last(['https://x/issues/1'])?.at).toBe(5);
    expect(reloaded.last(['https://y/issues/3'])).toBeUndefined();
    expect(Updates.from('not json').last(['https://x/issues/1'])).toBeUndefined();
  });
});

describe('cachedAvatar', () => {
  const day = 86_400_000;
  const io = (saved?: { at: number; png: Uint8Array }, fetched?: Uint8Array) => {
    const log: string[] = [];
    let kept = saved;
    return {
      log,
      kept: () => kept,
      io: {
        now: () => 10 * day,
        read: async () => kept,
        write: async (png: Uint8Array) => void ((kept = { at: 10 * day, png }), log.push('write')),
        fetch: async (url: string) => (log.push(url), fetched),
      },
    };
  };
  const old = new Uint8Array([1]), fresh = new Uint8Array([2]);

  test('a picture under a week old is used as it is', async () => {
    const { io: deps, log } = io({ at: 5 * day, png: old }, fresh);
    expect(await cachedAvatar('acme', deps)).toEqual(old);
    expect(log).toEqual([]);
  });

  test('none, or one over a week old, is fetched from GitHub and kept', async () => {
    const { io: deps, log } = io({ at: 2 * day, png: old }, fresh);
    expect(await cachedAvatar('acme', deps)).toEqual(fresh);
    expect(log).toEqual(['https://github.com/acme.png?size=128', 'write']);
    expect(await cachedAvatar('acme', io(undefined, fresh).io)).toEqual(fresh);
  });

  test('GitHub out of reach: an old picture beats none', async () => {
    expect(await cachedAvatar('acme', io({ at: 2 * day, png: old }, undefined).io)).toEqual(old);
    expect(await cachedAvatar('acme', io(undefined, undefined).io)).toBeUndefined();
  });
});

describe('pull request triage', () => {
  const bug = (n: number, extra: Record<string, unknown> = {}, live: Record<string, unknown> | null = {}) => ({
    id: `bug${n}`, title: `t${n}`, status: 'OPEN', originUrl: `https://github.com/acme/widget/pull/${n}`, headRef: `refs/heads/b${n}`,
    lastEdit: `2026-11-0${n}T00:00:00Z`, author: { login: 'someone' }, ...extra,
    live: live && { reviewRequests: [], reviewDecision: null, checks: 'SUCCESS', isDraft: false, updatedAt: `2026-12-0${n}T00:00:00Z`, ...live },
  });
  const answer = (...nodes: unknown[]) => ({ data: { githubViewer: 'me', repositories: { nodes: [{ name: 'acme/widget', allBugs: { nodes } }, { name: 'acme/empty', allBugs: { nodes: [] } }] } } });

  test('the git-bug server\'s answer becomes my pull requests and those asking for my review', () => {
    const prs = parseGitBug(answer(
      bug(1, { status: 'DRAFT', author: { login: 'me' } }, { checks: 'FAILURE' }),
      bug(2, {}, { reviewRequests: ['me', 'acme/team'] }),
      bug(3, {}, { reviewDecision: 'APPROVED', checks: null, reviewRequests: ['acme/team'] }),
      bug(4, { author: { login: 'me' }, headRef: 'b4' }, null),
    ));
    expect(prs).toEqual([
      { id: 'bug1', repo: 'acme/widget', number: 1, title: 't1', url: 'https://github.com/acme/widget/pull/1', draft: true, checks: 'fail', review: '',
        updated: Date.parse('2026-12-01T00:00:00Z'), branch: 'b1', mine: true },
      { id: 'bug2', repo: 'acme/widget', number: 2, title: 't2', url: 'https://github.com/acme/widget/pull/2', draft: false, checks: 'pass', review: '',
        updated: Date.parse('2026-12-02T00:00:00Z'), branch: 'b2', mine: false },
      { id: 'bug4', repo: 'acme/widget', number: 4, title: 't4', url: 'https://github.com/acme/widget/pull/4', draft: false, checks: 'none', review: '',
        updated: Date.parse('2026-11-04T00:00:00Z'), branch: 'b4', mine: true },
    ]);
  });

  test('no viewer login, or an error, is no pull requests rather than everyone\'s', () => {
    const noViewer = answer(bug(1, { author: { login: '' } }));
    noViewer.data.githubViewer = '';
    expect(parseGitBug(noViewer)).toEqual([]);
    expect(parseGitBug({ errors: [{ message: 'nope' }] })).toEqual([]);
  });

  test('one query asks every repository for open and draft pull requests', () => {
    expect(GITBUG_QUERY).toContain('kind:pr status:open status:draft');
    expect(GITBUG_QUERY).toContain('githubViewer');
  });

  test('one pull request in full: its description, then what was said, oldest first', () => {
    const who = (login: string) => ({ login, displayName: login.toUpperCase() });
    const detail = parseDetail({ data: { githubViewer: 'me', repository: { name: 'acme/widget', allBugs: { nodes: [{
      ...bug(9, { author: who('me') }), baseRef: 'refs/heads/main', labels: [{ name: 'bug' }],
      timeline: { nodes: [
        { __typename: 'BugCreateTimelineItem', message: '## What\nfix it', createdAt: '2026-12-01T00:00:00Z', author: who('me') },
        { __typename: 'BugLabelChangeTimelineItem' },
        { __typename: 'BugAddReviewCommentTimelineItem', body: 'off by one', path: 'src/a.rs', startLine: 7, date: '2026-12-03T00:00:00Z', author: who('rev') },
        // GitHub files every batch of line comments under an empty review: nothing to read.
        { __typename: 'BugAddReviewTimelineItem', state: 'COMMENTED', body: '', date: '2026-12-03T00:00:00Z', author: who('rev') },
        { __typename: 'BugAddReviewTimelineItem', state: 'APPROVED', body: '', date: '2026-12-04T00:00:00Z', author: who('rev') },
        { __typename: 'BugAddCommentTimelineItem', message: 'ping', createdAt: '2026-12-02T00:00:00Z', author: { login: '', displayName: 'Bot' } },
      ] },
    }] } } } });
    expect(detail).toEqual({
      pr: { id: 'bug9', repo: 'acme/widget', number: 9, title: 't9', url: 'https://github.com/acme/widget/pull/9', draft: false, checks: 'pass',
        review: '', updated: Date.parse('2026-12-09T00:00:00Z'), branch: 'b9', mine: true },
      state: 'open', base: 'main', labels: ['bug'], author: 'me', body: '## What\nfix it',
      events: [
        { kind: 'comment', who: 'Bot', at: Date.parse('2026-12-02T00:00:00Z'), text: 'ping' },
        { kind: 'note', who: 'rev', at: Date.parse('2026-12-03T00:00:00Z'), text: 'off by one', path: 'src/a.rs', line: 7 },
        { kind: 'review', who: 'rev', at: Date.parse('2026-12-04T00:00:00Z'), text: '', state: 'APPROVED' },
      ],
    });
    expect(parseDetail({ data: { githubViewer: 'me', repository: { name: 'acme/widget', allBugs: { nodes: [] } } } })).toBeUndefined();
    // git-bug closes a merged pull request like any other; its merge commit tells them apart.
    const merged = (extra: object) => parseDetail({ data: { githubViewer: 'me', repository: { name: 'acme/widget', allBugs: { nodes: [{ ...bug(9), ...extra }] } } } })?.state;
    expect(merged({ status: 'CLOSED', mergeCommit: 'abc' })).toBe('merged');
    expect(merged({ status: 'CLOSED', mergeCommit: null })).toBe('closed');
    expect(parseDetail({ data: { githubViewer: 'me', repository: null } })).toBeUndefined();
    expect(PR_DETAIL_QUERY).toContain('$repo: String');
  });

  test('any GitHub pull request address is looked up by the address git-bug imported it from', () => {
    expect(detailQuery('https://github.com/acme/widget/pull/9')).toEqual(
      { repo: 'acme/widget', q: 'kind:pr metadata:github-url:"https://github.com/acme/widget/pull/9"' });
    // Nothing else, and nothing that could close the quotes: the address is spliced into a query.
    for (const url of ['https://github.com/acme/widget/issues/9', 'https://github.com/a"b/c/pull/1', 'https://evil.io/a/b/pull/1',
      'https://github.com/acme/widget/pull/9/files', 'https://github.com/acme/widget/pull/9 x'])
      expect(detailQuery(url)).toBeUndefined();
  });

  test('to triage first, then the ones to land, then the boring; newest first within each', () => {
    const at = (n: number) => ({ repo: 'a/b', number: n, title: '', url: `u${n}`, draft: false, checks: 'pass' as const, review: '', updated: n, branch: '', mine: true });
    const verdicts = new Verdicts();
    verdicts.set('u1', 'land', 1);
    verdicts.set('u3', 'boring', 1);
    expect(triaged([at(1), at(2), at(3), at(4)], verdicts, []).map((p) => p.number)).toEqual([4, 2, 1, 3]);
  });

  test('verdicts are kept across a reload, and a damaged file starts empty', () => {
    const verdicts = new Verdicts();
    verdicts.set('u1', 'land', 7);
    expect(Verdicts.from(verdicts.dump()).get('u1')).toBe('land');
    expect(Verdicts.from('{').get('u1')).toBeUndefined();
  });
});

describe('announcements', () => {
  const line = (at: number, pane: number | null, text: string, level = 'ok') => JSON.stringify({ at, level, pane, text });

  test('complete lines after `since` become announcements; a partial line waits', () => {
    const journal = new Journal(100);
    const first = journal.read(`${line(100, 3, 'old')}\n${line(101, 3, 'Node tests pass.')}\n{"at":102,`);
    expect(first).toEqual([{ at: 101, level: 'ok', pane: 3, text: 'Node tests pass.' }]);
    expect(journal.read(`"level":"err","pane":4,"text":"red"}\n`)).toEqual([{ at: 102, level: 'err', pane: 4, text: 'red' }]);
    expect(journal.since).toBe(102);
  });

  test('lines with no pane, bad JSON or an unknown level are skipped', () => {
    const journal = new Journal(0);
    const got = journal.read([line(1, null, 'no tab'), 'not json', line(2, 1, 'x', 'shout'), line(3, 1, 'kept', 'warn'), ''].join('\n'));
    expect(got.map((s) => s.text)).toEqual(['kept']);
  });

  test('a post carries the level and the tab name, else the pane number', () => {
    const tabs = [{ pane: 3, name: 'wezterm3', path: '/x', claude: undefined }];
    expect(announcedPost({ at: 5, level: 'warn', pane: 3, text: 'hi' }, tabs as any)).toEqual({ pane: 3, tab: 'wezterm3', at: 5, text: 'hi', level: 'warn' });
    expect(announcedPost({ at: 5, level: 'ok', pane: 9, text: 'hi' }, tabs as any).tab).toBe('pane 9');
  });

  test('a restarted bridge resumes after the newest announcement it posted', () => {
    const posts = new Posts();
    posts.add({ pane: 1, tab: 't', text: 'summary', at: 900 });
    posts.add({ pane: 1, tab: 't', text: 'said', at: 500, level: 'ok' });
    expect(lastAnnounced(posts.list(), 42)).toBe(500);
    expect(lastAnnounced([], 42)).toBe(42);
  });
});
