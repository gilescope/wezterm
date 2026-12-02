import { timingSafeEqual } from 'node:crypto';

/** `Authorization: Bearer <token>`, compared in constant time. */
export function tokenMatches(header: string | undefined | null, token: string): boolean {
  if (!token || !header?.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice(7));
  const wanted = Buffer.from(token);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}
