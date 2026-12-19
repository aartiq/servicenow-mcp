import { beforeAll } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Every write tool now leaves an audit entry. Keep test runs out of the real ~/.config/nowaikit/audit.jsonl.
if (!process.env.NOWAIKIT_AUDIT_LOG) {
  process.env.NOWAIKIT_AUDIT_LOG = join(mkdtempSync(join(tmpdir(), 'nwk-audit-')), 'audit.jsonl');
}
beforeAll(() => {
  process.env.SERVICENOW_INSTANCE_URL = 'https://test.service-now.com';
});
