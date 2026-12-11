/** @param {string | undefined} configured */
export function getAuthEmailSender(configured) {
  if (!configured || /\p{Cc}/u.test(configured)) return null;
  const from = configured.trim();
  if (!from || from.length > 300) return null;

  const address = from.match(/^[^<>]+<([^<>]+)>$/u)?.[1] ?? from;
  const domain = address.match(/^[^\s<>@,;:"()[\]\\]+@([a-z0-9.-]+\.[a-z0-9-]+)$/i)?.[1];
  if (!domain || domain.length > 253 || domain.split(".").some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return null;

  return { from, domain };
}
