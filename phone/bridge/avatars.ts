// An org's GitHub picture, for a tab's badge on the phone in place of its initial. Kept
// by the bridge, so the phone never asks GitHub, and a week is plenty: orgs rarely change it.

const WEEK = 7 * 86_400_000;

export type AvatarIo = {
  now: () => number;
  read: () => Promise<{ at: number; png: Uint8Array } | undefined>;
  write: (png: Uint8Array) => Promise<void>;
  /** The PNG at `url`, after redirects; undefined when it cannot be had. */
  fetch: (url: string) => Promise<Uint8Array | undefined>;
};

export async function cachedAvatar(org: string, io: AvatarIo): Promise<Uint8Array | undefined> {
  const kept = await io.read();
  if (kept && io.now() - kept.at < WEEK) return kept.png;
  const png = await io.fetch(`https://github.com/${org}.png?size=128`);
  if (!png) return kept?.png; // offline: an old picture beats none
  await io.write(png);
  return png;
}
