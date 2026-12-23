import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatMessage, parseRoster, post, readNew, resolveTo, tabLink, type Roster } from './chatter';

const HOME = '/Users/me';
const TABS = [
  '/Users/me/git/gilescope/wezterm/\t3\tclaude=11111111-2222-3333-4444-555555555555',
  '  /Users/me/git/gilescope/wezterm/phone\t4',
  '/Users/me/git/midnightntwrk/midnight-node41/\t7\tclaude_home=.claude-shielded\tclaude=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  '/Users/me/notes\t9',
  '#history 1 1,2',
].join('\n');

test('every tab, root or child, is on the roster with its link and Claude account', () => {
  const roster = parseRoster(TABS, HOME);
  expect(roster.map((r) => [r.pane, r.tab, r.child, r.account ?? '-', r.session?.slice(0, 8) ?? '-'])).toEqual([
    [3, 'tab://gilescope/wezterm', false, 'personal', '11111111'],
    [4, 'tab://gilescope/wezterm/phone', true, '-', '-'],
    [7, 'tab://midnightntwrk/midnight-node41', false, 'shielded', 'aaaaaaaa'],
    [9, 'tab://~/notes', false, '-', '-'],
  ]);
});

test('a tab link names the clone under ~/git, else the path from home', () => {
  expect(tabLink('/Users/me/git/org/repo2/', HOME)).toBe('tab://org/repo2');
  expect(tabLink('/Users/me/data/x', HOME)).toBe('tab://~/data/x');
  expect(tabLink('/opt/x', HOME)).toBe('tab:///opt/x');
});

test('a message is addressed by clone name, tab link or session start', () => {
  const roster = parseRoster(TABS, HOME);
  expect(resolveTo('midnight-node41', roster)?.pane).toBe(7);
  expect(resolveTo('tab://gilescope/wezterm', roster)?.pane).toBe(3);
  expect(resolveTo('aaaaaaaa', roster)?.pane).toBe(7);
  // Too short to be a session, and no clone of that name.
  expect(resolveTo('aaaa', roster)).toBeUndefined();
});

test('a message cannot smuggle terminal escapes into the chatter view', () => {
  const line = formatMessage(
    { t: '2026-12-23T10:05:00.000Z', from: { tab: 'tab://a/b', pane: 1 }, to: 'tab://c/d', text: 'hi\u001b]8;;evil\u0007 there\r\nnext' },
    { tz: 'UTC' },
  );
  expect(line).toBe('10:05  tab://a/b → tab://c/d  hi]8;;evil there ⏎ next');
});

test('post appends a private line; read gives each reader only what is new to it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chatter-'));
  const roster: Roster = parseRoster(TABS, HOME);
  post(dir, roster, { pane: 3, text: 'starting the restore work' });
  post(dir, roster, { pane: 7, to: 'wezterm', text: 'node41 needs the tab search' });
  const log = join(dir, 'chatter.jsonl');
  expect(statSync(log).mode & 0o777).toBe(0o600);
  expect(readFileSync(log, 'utf8').trim().split('\n')).toHaveLength(2);

  const first = readNew(dir, 'reader-a');
  expect(first.map((m) => [m.from.tab, m.to ?? '', m.from.session?.slice(0, 8) ?? ''])).toEqual([
    ['tab://gilescope/wezterm', '', '11111111'],
    ['tab://midnightntwrk/midnight-node41', 'tab://gilescope/wezterm', 'aaaaaaaa'],
  ]);
  expect(readNew(dir, 'reader-a')).toEqual([]);
  post(dir, roster, { pane: 9, text: 'third' });
  expect(readNew(dir, 'reader-a').map((m) => m.text)).toEqual(['third']);
  expect(readNew(dir, 'reader-b')).toHaveLength(3);
});

test('a sender wezterm does not know still posts, as unknown', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chatter-'));
  post(dir, parseRoster(TABS, HOME), { pane: undefined, text: 'from a script' });
  expect(readNew(dir, 'r')[0].from).toEqual({ tab: 'unknown' });
});

test('an address nobody has is refused, not posted to the room', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chatter-'));
  expect(() => post(dir, parseRoster(TABS, HOME), { pane: 3, to: 'nobody-here', text: 'x' })).toThrow(/no tab matches "nobody-here"/);
});
