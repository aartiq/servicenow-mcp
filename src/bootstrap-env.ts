/**
 * Loads `.env` and applies the documented config aliases. It must be the first import of every entry
 * point: ES modules evaluate imports before the importing file's body, and the instance manager reads
 * its configuration when it is first imported.
 */
import dotenv from 'dotenv';
import { applyCompatAliases } from './utils/compat.js';
import { envFileResult } from './utils/env-file.js';
import { configureProxy } from './utils/proxy.js';

// quiet: suppress dotenv v17+ startup banner (keeps MCP stdio + CLI output clean)
// The CLI has already read the file, with its own precedence rules (utils/env-file.ts).
if (!envFileResult()) dotenv.config({ quiet: true });

// HTTPS_PROXY / HTTP_PROXY / NO_PROXY (also when they come from .env). Must run before the first
// outbound request, so it sits here with the rest of the environment setup. No-op without a proxy.
await configureProxy();

/** Notes from alias handling (e.g. unknown persona), logged by the server once its logger is up. */
export const compatNotes = applyCompatAliases();
