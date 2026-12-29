import { expect, it } from 'vitest';
import { homedir } from 'node:os';

it('tests never see the real home folder', () => {
  expect(homedir()).toContain('nowaikit-test-home-');
});
