import { describe, it, expect } from 'vitest';
import { parseMarkdown } from '../../src/reports/index.js';

const titles = (md: string) => parseMarkdown(md, { title: 't', capability: 'scan-health', instanceName: 'dev', instanceUrl: 'https://x' }).findings.map((f) => f.title);

describe('what counts as a finding', () => {
  it('leaves out the severity legend, however it is written', () => {
    expect(titles('## Severity legend\n- **[CRITICAL]:** Immediate action required; service impact likely.\n- [HIGH] — Action needed within 24-48 hours.\n- [MEDIUM] Plan remediation within 1-2 weeks.\n- [LOW]: Monitoring recommended; no immediate action required.\n- [INFO] No action required; noted for awareness.\n- [LOW] Housekeeping; address during next maintenance window')).toEqual([]);
  });
  it('keeps findings that start with a name, a table, a quote or bold text', () => {
    expect(titles('- [HIGH] **Expired certificate** - mail\n- [LOW] `sys_script` rule left on\n- [LOW] "Order" flow failed\n- [INFO] 12 jobs disabled\n- [HIGH] ACL-03 Open table')).toHaveLength(5);
  });
  it('takes punctuation after the label away, not the finding', () => expect(titles('- [HIGH]: Expired certificate\n- **[LOW]:** Old logs\n- [LOW] \u2014 Big table')).toEqual(['Expired certificate', 'Old logs', 'Big table']));
  it('finds a summary written under plain capitals', () => {
    expect(parseMarkdown('## What changed\nFirst run.\n\n## Report\n\nEXECUTIVE SUMMARY\nTwo certificates expired.\n\nFINDINGS\n[HIGH] x', { title: 't', capability: 'c', instanceName: 'd', instanceUrl: 'https://x' }).executiveSummary).toBe('Two certificates expired.');
  });
  it('keeps a CVE number whole', () => expect(titles('- [MEDIUM] CVE-2026-138442 status unknown')).toEqual(['CVE-2026-138442 status unknown']));
});
