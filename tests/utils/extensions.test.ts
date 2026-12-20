/**
 * Extension negotiation helpers (SEP-3392 revision handling).
 */
import { describe, it, expect } from 'vitest';
import { acceptsRevision, declaredExtension, peerSupportsExtension } from '../../src/utils/extensions.js';

const TASKS = 'io.modelcontextprotocol/tasks';

describe('extension revisions', () => {
  it('treats an absent revision as the initial one we serve', () => {
    expect(peerSupportsExtension({ extensions: { [TASKS]: {} } }, TASKS)).toBe(true);
  });

  it('turns the extension off when the peer names a revision we do not know', () => {
    expect(peerSupportsExtension({ extensions: { [TASKS]: { revision: '2027-01-01' } } }, TASKS)).toBe(false);
    expect(acceptsRevision(TASKS, { revision: 3 })).toBe(false);
  });

  it('is false when the peer did not declare the extension at all', () => {
    expect(peerSupportsExtension({ extensions: {} }, TASKS)).toBe(false);
    expect(peerSupportsExtension(undefined, TASKS)).toBe(false);
    expect(declaredExtension({ extensions: { [TASKS]: null } }, TASKS)).toEqual({});
  });
});
