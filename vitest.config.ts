import { mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// Tests run with an empty home folder, so none of them can read or change the real NowAIKit settings of
// whoever runs them. The workers inherit it.
process.env.npm_config_cache ??= join(homedir(), '.npm');
process.env.HOME = process.env.USERPROFILE = mkdtempSync(join(tmpdir(), 'nowaikit-test-home-'));
// Windows apps keep their settings here instead.
if (process.platform === 'win32') {
  process.env.APPDATA = join(process.env.HOME, 'AppData', 'Roaming');
  process.env.LOCALAPPDATA = join(process.env.HOME, 'AppData', 'Local');
}

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    // Agent worktrees under .claude/ hold copies of the tests; never collect them.
    exclude: ['**/node_modules/**', '**/dist/**', '.claude/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: ['node_modules/', 'tests/', 'dist/']
    }
  }
});
