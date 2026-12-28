/**
 * Stored secrets never leave the client.
 *
 * The Table API gives an admin the password hash of a user (sys_user.user_password) and the stored
 * value of other credential fields. No tool needs them, so they are taken out of every answer in
 * one place, before a tool, a report or an app sees the record. The key is removed, not masked: a
 * masked value could be written back by a copy or an import.
 */

const SECRET_FIELDS = new Set([
  'user_password',
  'password',
  'client_secret',
  'basic_auth_password',
  'jdbc_password',
  'scp_password',
  'key_store_password',
  'ssh_private_key',
  'private_key',
  'ssh_passphrase',
  'authentication_key',
  'privacy_key',
]);

/** Names of system properties whose value is a secret (glide.x.password, my.api_key). */
const SECRET_PROPERTY = /(?:^|[._-])(?:password|passwd|pwd|secret|client[._-]?secret|api[._-]?key|private[._-]?key|access[._-]?token|refresh[._-]?token|auth[._-]?token)$/i;

const text = (v: unknown): string => {
  if (v && typeof v === 'object') return text((v as { value?: unknown }).value);
  return typeof v === 'string' ? v : '';
};

/** True for a field that holds a secret, also when it is reached through a reference (caller_id.user_password). */
export function isSecretField(field: string): boolean {
  return SECRET_FIELDS.has(field.slice(field.lastIndexOf('.') + 1).toLowerCase());
}

/** True for a system property row whose value is a secret, by its type or by its name. */
export function isSecretProperty(name: unknown, type?: unknown): boolean {
  return /^password2?$/i.test(text(type)) || SECRET_PROPERTY.test(text(name));
}

function strip(node: unknown, table?: string): void {
  if (Array.isArray(node)) {
    for (const item of node) strip(item, table);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const rec = node as Record<string, unknown>;
  if (table === 'sys_properties' && 'value' in rec && isSecretProperty(rec['name'], rec['type'])) delete rec['value'];
  // Stats rows name the grouped field in a pair: { field, value }.
  if (typeof rec['field'] === 'string' && 'value' in rec && isSecretField(rec['field'])) delete rec['value'];
  for (const key of Object.keys(rec)) {
    // A value, or a { value, display_value } pair. A column definition of that name stays.
    const v = rec[key];
    const isValue = v === null || typeof v !== 'object' || 'value' in v || 'display_value' in v;
    if (isSecretField(key) && isValue) delete rec[key];
    else if (rec[key] && typeof rec[key] === 'object') strip(rec[key], table);
  }
}

/** Take stored secrets out of a parsed answer from an instance. Changes it in place and returns it. */
export function withoutSecrets<T>(body: T, url = ''): T {
  strip(body, /\/table\/([a-z0-9_]+)/i.exec(url)?.[1]?.toLowerCase());
  return body;
}
