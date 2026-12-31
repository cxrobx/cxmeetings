/**
 * Session ids are v4 UUID directory names. Every route that turns a caller's id into a path must
 * check it here first: Express decodes `%2F` in route params, so an unchecked id could traverse
 * out and create directories.
 */
export const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isSessionId(id: unknown): id is string {
  return typeof id === 'string' && SESSION_ID_RE.test(id);
}
