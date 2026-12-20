/**
 * Helpers for MCP extension negotiation (SEP-2133 extensions, SEP-3392 lifecycle).
 *
 * SEP-3392: an Experimental or Beta extension that makes a breaking change adds or increments a
 * `revision` string in its settings object. An absent `revision` means the initial revision, and a
 * peer that receives a `revision` it does not know SHOULD NOT enable the extension. NowAIKit serves the
 * initial revision of every extension it implements, so a client settings object that names any other
 * revision turns that extension off for the request.
 */

/** Revisions NowAIKit understands per extension, beyond the implicit initial one (absent `revision`). */
const KNOWN_REVISIONS: Record<string, string[]> = {};

/** The settings object a peer declared for an extension, or undefined when it did not declare it. */
export function declaredExtension(caps: unknown, id: string): Record<string, unknown> | undefined {
  const extensions = (caps as { extensions?: Record<string, unknown> } | undefined)?.extensions;
  if (!extensions || typeof extensions !== 'object' || !(id in extensions)) return undefined;
  const settings = extensions[id];
  return settings && typeof settings === 'object' ? (settings as Record<string, unknown>) : {};
}

/** True when the declared settings name a revision we can speak (absent = the initial revision). */
export function acceptsRevision(id: string, settings: Record<string, unknown> | undefined): boolean {
  if (!settings) return false;
  const revision = settings['revision'];
  if (revision === undefined || revision === null) return true;
  return typeof revision === 'string' && (KNOWN_REVISIONS[id] ?? []).includes(revision);
}

/** The peer declared the extension with a revision we understand. */
export function peerSupportsExtension(caps: unknown, id: string): boolean {
  return acceptsRevision(id, declaredExtension(caps, id));
}
