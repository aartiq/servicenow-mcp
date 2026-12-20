/**
 * Strip values that must not leave the user's machine before a lesson becomes a craft draft
 * (data-model.md#publication-boundaries and #environment): ServiceNow instance hosts, sys_ids, emails,
 * credentials and tokens, IP addresses and local paths. Replacements are labelled placeholders.
 */
export interface Redaction { kind: string; count: number }

const RULES: Array<{ kind: string; re: RegExp; to: string | ((...m: string[]) => string) }> = [
  // Credentials and tokens first, so later rules do not split them.
  { kind: 'private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, to: '<private-key>' },
  { kind: 'JWT', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, to: '<token>' },
  { kind: 'authorization header', re: /\b(Authorization\s*[:=]\s*)(?:Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]+/gi, to: (_m, p) => `${p}<redacted>` },
  { kind: 'bearer token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/g, to: 'Bearer <token>' },
  { kind: 'API key', re: /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b/g, to: '<api-key>' },
  { kind: 'secret value', re: /\b(password|passwd|pwd|secret|client_secret|api[_-]?key|access[_-]?token|refresh[_-]?token|token)(["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, to: (_m, k, sep) => `${k}${sep}<redacted>` },
  { kind: 'URL credentials', re: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, to: (_m, s) => `${s}<user>:<redacted>@` },
  // ServiceNow identifiers.
  { kind: 'instance host', re: /\b[a-z0-9][a-z0-9-]*\.(service-now|servicenowservices)\.com\b/gi, to: (_m, d) => `<instance>.${d.toLowerCase()}.com` },
  { kind: 'sys_id', re: /\b[0-9a-f]{32}\b/gi, to: '<sys_id>' },
  // People and machines.
  { kind: 'email address', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, to: '<email>' },
  { kind: 'IP address', re: /\b(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}\b/g, to: '<ip>' },
  { kind: 'local path', re: /(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)[^\s/\\"'`]+/g, to: '<home>' },
];

export function redactSecrets(text: string): { text: string; redactions: Redaction[] } {
  let out = text;
  const redactions: Redaction[] = [];
  for (const rule of RULES) {
    let count = 0;
    out = out.replace(rule.re, (...args: unknown[]) => {
      count++;
      const groups = args.slice(0, -2).map((x) => String(x ?? ''));
      return typeof rule.to === 'string' ? rule.to : rule.to(...groups);
    });
    if (count) redactions.push({ kind: rule.kind, count });
  }
  return { text: out, redactions };
}
