/**
 * What a `nowaikit ...` command line starts, and the environment it needs. Kept apart from index.ts
 * because this has to run before anything imports the instance manager, which reads its
 * configuration the moment it is loaded.
 */
import { applyCompatAliases, isServerFlag } from '../utils/compat.js';
import { loadEnvFile, type EnvFileResult } from '../utils/env-file.js';

type Env = Record<string, string | undefined>;

/** True when TRANSPORT names an HTTP transport, which only ever means "start the server". */
export function wantsHttp(env: Env): boolean {
  return /^(http|sse)$/i.test((env.TRANSPORT || '').trim());
}

/**
 * True when the command line means "start the MCP server" instead of the interactive CLI:
 *   - `nowaikit mcp`, or NOWAIKIT_MCP=1;
 *   - only server flags (`npx nowaikit --allow-write`);
 *   - no arguments, with stdio piped (an MCP client launched us) or TRANSPORT=http|sse set.
 */
export function startsServer(argv: string[], env: Env, piped: boolean): boolean {
  const onlyServerFlags = argv.length > 0 && argv[0]!.startsWith('--') &&
    argv.every((a, i) => isServerFlag(a) || (i > 0 && isServerFlag(argv[i - 1]!) && !a.startsWith('--')));
  return env.NOWAIKIT_MCP === '1' || argv[0] === 'mcp' || onlyServerFlags || (argv.length === 0 && (piped || wantsHttp(env)));
}

/** Load .env and apply the configuration aliases for the commands that connect with them. */
export function prepareEnvironment(argv: string[], env: Env, piped: boolean, options: { cwd?: string; home?: string } = {}): EnvFileResult | undefined {
  const server = startsServer(argv, env, piped) || argv[0] === 'serve';
  if (!server && argv[0] !== 'doctor') return undefined;
  // Started by hand over HTTP: listen on this machine only, like `nowaikit serve`, unless HOST says otherwise.
  const byHand = argv.length === 0 && !piped && wantsHttp(env);
  const result = loadEnvFile({ ...options, env });
  if (byHand && !env.HOST) env.HOST = '127.0.0.1';
  // `doctor --instance x` handles its own flag, so only the names from the environment are mapped there.
  applyCompatAliases(env, server ? argv : []);
  return result;
}
