/**
 * The .env file in the current directory, as `nowaikit`, `nowaikit mcp`, `nowaikit serve` and
 * `nowaikit doctor` read it. Precedence, highest first:
 *
 *   1. Launch flags (--allow-write, --instance, --port ...).
 *   2. Real environment variables: a shell export, or the env block of an MCP client. A name that is
 *      already set is never replaced, even when it is set to an empty string.
 *   3. Instances saved by `nowaikit setup`. When there is at least one, the ServiceNow connection
 *      settings in .env (URL, user, password, client id, token, instances file) are skipped as a
 *      group, so a project folder can neither replace a saved login nor mix with it.
 *   4. The .env file.
 *
 * Variables that change how Node itself loads code or checks certificates are never taken from the
 * file: a folder you happen to be in must not be able to switch TLS checks off.
 *
 * `node dist/server.js` (a source checkout or the Docker image) keeps loading .env through
 * bootstrap-env.ts as it always has, unless the CLI has already done it here.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import dotenv from 'dotenv';

type Env = Record<string, string | undefined>;

export interface EnvFileResult {
  /** The file that was read, when there is one. */
  path?: string;
  /** Names taken from the file. */
  applied: string[];
  /** Connection settings left out because saved instances are in use. */
  skippedConnection: string[];
  /** Names that are never read from a file. */
  refused: string[];
}

/** Everything that says which instance to connect to, or how to sign in. SN_DEFAULT_INSTANCE only picks a saved one. */
const CONNECTION = /^(SERVICENOW_.+|SN_INSTANCE_.+|SN_INSTANCES_CONFIG|SN_USERNAME|SN_PASSWORD|SN_OAUTH_.+|SN_AUTH_METHOD|SN_BEARER_TOKEN)$/;
const NEVER = /^(NODE_OPTIONS|NODE_PATH|NODE_TLS_REJECT_UNAUTHORIZED|PATH|HOME|USERPROFILE|LD_.+|DYLD_.+)$/;

function hasSavedInstances(home: string): boolean {
  try {
    const raw = JSON.parse(readFileSync(join(home, '.config', 'nowaikit', 'instances.json'), 'utf8')) as { instances?: object };
    return Object.keys(raw.instances ?? {}).length > 0;
  } catch {
    return false;
  }
}

let last: EnvFileResult | undefined;

/** What loadEnvFile() did in this process, or undefined when it has not run. */
export function envFileResult(): EnvFileResult | undefined {
  return last;
}

export function loadEnvFile(options: { cwd?: string; env?: Env; home?: string } = {}): EnvFileResult {
  const env = options.env ?? process.env;
  const path = join(options.cwd ?? process.cwd(), '.env');
  const result: EnvFileResult = { applied: [], skippedConnection: [], refused: [] };
  last = result;
  if (!existsSync(path)) return result;
  let values: Record<string, string>;
  try {
    values = dotenv.parse(readFileSync(path));
  } catch {
    return result; // Unreadable (a folder, no permission): the same as no file.
  }
  result.path = path;
  const saved = hasSavedInstances(options.home ?? homedir());
  for (const [name, value] of Object.entries(values)) {
    if (env[name] !== undefined) continue;
    if (NEVER.test(name)) result.refused.push(name);
    else if (saved && CONNECTION.test(name)) result.skippedConnection.push(name);
    else {
      env[name] = value;
      result.applied.push(name);
    }
  }
  return result;
}
