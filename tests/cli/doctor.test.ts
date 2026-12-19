import { describe, it, expect } from 'vitest';
import { advisoryChecks, basicAuthCheck, classifyProbe, compareVersions, inspectClientConfig } from '../../src/cli/doctor.js';
import { checkAdvisories } from '../../src/servicenow/release.js';

describe('doctor helpers', () => {
  it('compares versions', () => {
    expect(compareVersions('4.21.0', '5.0.0')).toBe(-1);
    expect(compareVersions('v20.11.1', '20.0.0')).toBe(1);
    expect(compareVersions('4.14.2', '4.14.2')).toBe(0);
  });

  it('recognises a healthy REST API, a hibernating PDI and other failures', () => {
    expect(classifyProbe(401, 'application/json', '{"error":{}}', '').state).toBe('up');
    expect(classifyProbe(200, 'text/html', '<html>Your instance is hibernating</html>', '').state).toBe('hibernating');
    expect(classifyProbe(302, '', '', 'https://developer.servicenow.com/dev.do#!/home?wu=true').state).toBe('hibernating');
    expect(classifyProbe(503, 'text/html', 'Service Unavailable', '').state).toBe('down');
    expect(classifyProbe(302, '', '', 'https://login.example.com/sso').state).toBe('unexpected');
  });

  it('finds the nowaikit entry in a client config and checks its script exists', () => {
    const ok = inspectClientConfig(JSON.stringify({ mcpServers: { nowaikit: { command: 'npx', args: ['-y', 'nowaikit'] } } }), 'mcpServers');
    expect(ok).toMatchObject({ found: true, launch: 'npx -y nowaikit' });
    const missing = inspectClientConfig(JSON.stringify({ mcpServers: { servicenow: { command: 'node', args: ['/nope/dist/server.js'] } } }), 'mcpServers');
    expect(missing.problem).toMatch(/does not exist/);
    expect(inspectClientConfig(JSON.stringify({ servers: { nowaikit: { url: 'https://mcp.nowaikit.com/mcp' } } }), 'servers')).toMatchObject({ found: true });
    expect(inspectClientConfig('{ broken', 'mcpServers').problem).toMatch(/not valid JSON/);
    expect(inspectClientConfig(JSON.stringify({ mcpServers: { other: { command: 'x' } } }), 'mcpServers').found).toBe(false);
  });
});

describe('doctor tool-list cost', () => {
  it('flags a client that lists the full catalog and not one using lean or a package', () => {
    const full = inspectClientConfig(JSON.stringify({ mcpServers: { nowaikit: { command: 'npx', args: ['-y', 'nowaikit'] } } }), 'mcpServers');
    expect(full.fullToolList).toBe(true);
    const lean = inspectClientConfig(JSON.stringify({ mcpServers: { nowaikit: { command: 'npx', args: ['-y', 'nowaikit'], env: { MCP_TOOL_DISCOVERY: 'lean' } } } }), 'mcpServers');
    expect(lean.fullToolList).toBe(false);
    const flag = inspectClientConfig(JSON.stringify({ mcpServers: { nowaikit: { command: 'npx', args: ['-y', 'nowaikit', '--lean'] } } }), 'mcpServers');
    expect(flag.fullToolList).toBe(false);
  });
});

describe('doctor Basic auth restriction check', () => {
  const props = {
    'glide.authenticate.basic_auth.restriction.enforce': 'true',
    'glide.authenticate.basic_auth.restriction.active': 'true',
    'glide.authenticate.basic_auth.restriction.default_decision': 'Maintain current login - Basic Auth API and UI login allowed',
    'glide.authenticate.basic_auth.allowed_roles': 'snc_basic_auth_api_access',
  };
  it('is informational on releases without the restriction', () => {
    expect(basicAuthCheck({ authMethod: 'basic', props: {}, roles: new Set(), webServiceOnly: false }).status).toBe('info');
  });
  it('passes OAuth connections and allowlisted Basic accounts', () => {
    expect(basicAuthCheck({ authMethod: 'oauth', props, roles: new Set(), webServiceOnly: false }).status).toBe('ok');
    expect(basicAuthCheck({ authMethod: 'basic', props, roles: new Set(['snc_basic_auth_api_access']), webServiceOnly: false }).detail).toMatch(/stays allowed/);
    expect(basicAuthCheck({ authMethod: 'basic', props, roles: new Set(), webServiceOnly: true }).status).toBe('ok');
  });
  it('warns a Basic account that is not on the allowlist, and fails once the decision flips', () => {
    const warn = basicAuthCheck({ authMethod: 'basic', props, roles: new Set(['itil']), webServiceOnly: false });
    expect(warn.status).toBe('warn');
    expect(warn.detail).toMatch(/will break when the default decision flips/);
    expect(warn.fix).toMatch(/OAuth/);
    const fail = basicAuthCheck({ authMethod: 'basic', props: { ...props, 'glide.authenticate.basic_auth.restriction.default_decision': 'Deny' }, roles: new Set(), webServiceOnly: false });
    expect(fail.status).toBe('fail');
  });
});

describe('doctor security advisory check', () => {
  it('passes a build on the fixed list (demo2 build tag)', () => {
    const [r] = advisoryChecks(checkAdvisories('glide-australia-02-11-2026__patch5cw51-12-11-2026'));
    expect(r).toMatchObject({ id: 'advisory_cve_2026_138442', status: 'ok' });
    expect(r.fix).toBeUndefined();
  });
  it('warns with "check KB3241765" for an older build, never a verdict', () => {
    const [r] = advisoryChecks(checkAdvisories('glide-australia-02-11-2026__patch5bw44-10-30-2026'));
    expect(r.status).toBe('warn');
    expect(r.detail).toMatch(/Check KB3241765/);
    expect(r.detail).not.toMatch(/vulnerable/i);
    expect(r.fix).toMatch(/secondary sources/);
  });
  it('is informational for a newer patch or an unreadable build', () => {
    expect(advisoryChecks(checkAdvisories('glide-brazil-09-01-2026__patch3'))[0].status).toBe('info');
    expect(advisoryChecks(checkAdvisories('weird'))[0].status).toBe('info');
  });
});
