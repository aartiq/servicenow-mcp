import { afterEach, describe, expect, it } from 'vitest';
import { parseInstanceInput } from '../../src/cli/setup.js';

afterEach(() => { delete process.env.NOWAIKIT_ALLOW_INSECURE_HTTP; });

describe('the instance typed into setup', () => {
  it.each([
    'acme', ' ACME ', 'acme.service-now.com', 'acme.service-now.com/', 'https://acme.service-now.com', 'http://acme.service-now.com/',
    'https://acme.service-now.com/now/nav/ui/classic/params/target/incident_list.do', 'acme.service-now.com/nav_to.do?uri=home.do',
  ])('%s is read as the acme instance', (typed) => {
    expect(parseInstanceInput(typed)).toEqual({ url: 'https://acme.service-now.com', name: 'acme' });
  });

  it('keeps an address of its own, and http only where it is allowed', () => {
    expect(parseInstanceInput('https://help.acme.com/sp').url).toBe('https://help.acme.com');
    expect(parseInstanceInput('http://localhost:9000').url).toBe('https://localhost:9000');
    process.env.NOWAIKIT_ALLOW_INSECURE_HTTP = 'true';
    expect(parseInstanceInput('http://localhost:9000').url).toBe('http://localhost:9000');
  });
});
