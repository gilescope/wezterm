import { describe, expect, test } from 'bun:test';
import { tokenMatches } from './auth';
import { newText } from './delta';
import { pairingLink } from './pairing';
import { type Deps, handle } from './routes';
import { Posts } from './posts';
import { SYSTEM, parseVerdict, summaryPrompt } from './summarise';
import { mainTabs } from './tabs';
import { watcher } from './watch';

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
      { pane: 0, name: 'widget', cwd: '/Users/me/git/acme/widget/', claude: false },
      { pane: 3, name: 'gadget9', cwd: '/Users/me/git/acme/gadget9/', claude: true },
      { pane: 4, name: 'me', cwd: '/Users/me', claude: true },
    ]);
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
    };
    return { deps, sent, posts };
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
      summarise: async (to, news, soFar) => (asked.push(soFar ? [to.pane, news, 'so far'] : [to.pane, news]), news === 'dull' ? undefined : { text: `summary of ${news}`, asks: news.includes('?') || undefined }),
      post: (_tab, text, asks) => void posted.push(asks ? `ASK ${text}` : text),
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
