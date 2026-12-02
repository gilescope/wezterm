/** What the phone scans: where the bridge is, its token, and the certificate it must see. */
export function pairingLink(to: { host: string; port: number; token: string; pin: string }): string {
  const query = new URLSearchParams({ host: to.host, port: String(to.port), token: to.token, pin: to.pin });
  return `tabfeed://pair?${query}`;
}
