#!/usr/bin/env node
/**
 * nowaikit CLI entry point.
 *
 * Commands:
 *   nowaikit setup [--add]   — interactive setup wizard
 *   nowaikit web             — start the web dashboard in your browser
 *   nowaikit auth login      — per-user OAuth login
 *   nowaikit auth logout     — remove stored token
 *   nowaikit auth whoami     — show current authenticated user
 *   nowaikit instances list  — list configured instances
 *   nowaikit instances remove <name>  — remove an instance
 *   nowaikit capabilities    — list all Apex capabilities
 *   nowaikit run <capability> — run a capability in direct mode (BYOK)
 */
import { randomBytes } from 'node:crypto';
import './suppress-warnings.js'; // must be first: installs the warning filter before ora/cli-spinners load
import './load-env.js'; // before anything that loads the instance manager
import { startsServer } from './launch.js';
import { configureProxy } from '../utils/proxy.js';
import { Command } from 'commander';
import chalk from 'chalk';
import { execFileSync, spawn } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { runSetup } from './setup.js';
import { authLogin, authLogout, authWhoami, authTest } from './auth.js';
import { listInstances, removeInstance, getDefaultInstance, loadConfig } from './config-store.js';

// Read version from package.json so it stays in sync
const __cliDir = path.dirname(fileURLToPath(import.meta.url));
const __pkgJson = JSON.parse(readFileSync(path.resolve(__cliDir, '..', '..', 'package.json'), 'utf8'));
const CLI_VERSION: string = __pkgJson.version;
import { runShortcuts } from './shortcuts.js';
import { runDoctor } from './doctor.js';

// Brand colors (matches nowaikit.com — teal/navy palette)
// Terminal-adaptive: white/subtle/dim use chalk built-ins so text stays visible
// on both dark and light (bright-white) terminal backgrounds.
const teal    = chalk.hex('#00D4AA');
const navy    = chalk.hex('#0F4C81');
const bright  = chalk.hex('#00B899');
const dim     = chalk.gray;
const white   = chalk.bold;
const subtle  = chalk.dim;
const gray    = chalk.hex('#8B949E');
const success = chalk.hex('#10B981');
const err     = chalk.hex('#E8466A');

function logoText(): string {
  return white('Now') + teal.bold('AI') + white('Kit');
}

function cliBanner(): void {
  console.log('');
  console.log(teal.bold('  ███╗  ██╗ ██████╗ ██╗    ██╗') + '   ' + gray(' █████╗ ██╗') + '   ' + teal.bold('██╗  ██╗██╗████████╗'));
  console.log(teal.bold('  ████╗ ██║██╔═══██╗██║    ██║') + '   ' + gray('██╔══██╗██║') + '   ' + teal.bold('██║ ██╔╝██║╚══██╔══╝'));
  console.log(teal.bold('  ██╔██╗██║██║   ██║██║ █╗ ██║') + '   ' + gray('███████║██║') + '   ' + teal.bold('█████╔╝ ██║   ██║'));
  console.log(teal.bold('  ██║╚████║██║   ██║██║███╗██║') + '   ' + gray('██╔══██║██║') + '   ' + teal.bold('██╔═██╗ ██║   ██║'));
  console.log(teal.bold('  ██║ ╚███║╚██████╔╝╚███╔███╔╝') + '   ' + gray('██║  ██║██║') + '   ' + teal.bold('██║  ██╗██║   ██║'));
  console.log(teal.bold('  ╚═╝  ╚══╝ ╚═════╝  ╚══╝╚══╝') + '   ' + gray('╚═╝  ╚═╝╚═╝') + '   ' + teal.bold('╚═╝  ╚═╝╚═╝   ╚═╝') + '  ' + teal('✦'));
  console.log('');
  console.log(`  ${logoText()}  ${dim('—')} ${subtle('The #1 AI App for ServiceNow')}`);
  console.log(dim('  Connect ') + teal.bold('Any AI') + dim(' to ServiceNow. Instantly.'));
  console.log('');
}

/** Non-blocking update check — returns the newer version on npm, or null. */
async function checkForUpdate(): Promise<string | null> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    const res = await fetch('https://registry.npmjs.org/nowaikit/latest', {
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return null;
    const data = await res.json() as { version?: string };
    const latest = data.version;
    if (!latest || latest === CLI_VERSION) return null;

    // Simple semver comparison: split into parts and compare numerically
    const cur = CLI_VERSION.split('.').map(Number);
    const lat = latest.split('.').map(Number);
    const isNewer = lat[0] > cur[0]
      || (lat[0] === cur[0] && lat[1] > cur[1])
      || (lat[0] === cur[0] && lat[1] === cur[1] && lat[2] > cur[2]);
    return isNewer ? latest : null;
  } catch {
    // Network error, timeout, offline — skip silently
    return null;
  }
}

/** Run `npm install -g nowaikit@<version>` and report the outcome. */
async function installUpdate(version: string): Promise<boolean> {
  const { spawnSync } = await import('node:child_process');
  console.log(dim(`  Installing nowaikit@${version} ...`));
  // shell:true on Windows so `npm` resolves to npm.cmd (a bare spawn can't find the .cmd and the
  // self-update silently "fails"). POSIX doesn't need a shell.
  const r = spawnSync('npm', ['install', '-g', `nowaikit@${version}`], { stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status === 0) { console.log(success(`  ✓ Updated to ${version}`)); return true; }
  console.log(err(`  Update failed. Run it manually: npm install -g nowaikit@latest`));
  return false;
}

/**
 * If a newer version exists, offer a single yes/no. On yes, self-update and re-run the
 * original command on the new version. Non-interactive shells (pipes, CI) just see a one-line
 * notice and are never blocked. Suppress entirely with NOWAIKIT_NO_UPDATE_CHECK=1.
 */
async function maybePromptUpdate(latest: string | null): Promise<void> {
  if (!latest || process.env.NOWAIKIT_NO_UPDATE_CHECK === '1') return;
  const argv = process.argv.slice(2);
  if (argv[0] === 'update') return; // the `update` command handles it explicitly
  const interactive = process.stdout.isTTY && process.stdin.isTTY;
  const skipFlags = new Set(['-v', '--version', '-h', '--help']);

  // Non-interactive or a version/help query: notice only, no prompt.
  if (!interactive || argv.some(a => skipFlags.has(a))) {
    console.log('');
    console.log(chalk.hex('#FF6B35')(`  ⬆  Update available: ${CLI_VERSION} → ${latest}`));
    console.log(dim(`     Update any time with ${teal('npm install -g nowaikit@latest')}`));
    console.log('');
    return;
  }

  console.log('');
  console.log(chalk.hex('#FF6B35')(`  ⬆  A new version of NowAIKit is available: ${CLI_VERSION} → ${latest}`));
  const { confirm } = await import('@inquirer/prompts');
  let yes: boolean;
  try { yes = await confirm({ message: 'Update now?', default: true }); }
  catch { return; } // Ctrl-C — carry on with the current version
  if (!yes) { console.log(dim(`  Skipped. Update later with ${teal('npm install -g nowaikit@latest')}`)); console.log(''); return; }

  if (!(await installUpdate(latest))) { console.log(''); return; }

  // Re-run the original command on the freshly installed version so it just works.
  const { spawnSync } = await import('node:child_process');
  const re = spawnSync('nowaikit', argv, { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, NOWAIKIT_NO_UPDATE_CHECK: '1' } });
  if (re.error) { console.log(dim(`  Run your command again to use ${latest}.`)); process.exit(0); }
  process.exit(re.status ?? 0);
}

// If launched with no subcommand and stdio is piped (not a TTY), an MCP client such as Claude
// Desktop is running `nowaikit` and expects a JSON-RPC server on stdout. Start the MCP server
// instead of the interactive CLI, so `npx nowaikit` works directly as an MCP command. TRANSPORT=http
// or sse starts it from a terminal too, and NOWAIKIT_MCP=1 forces it (see launch.ts). In this mode we
// skip the update check and CLI parsing so stdout stays clean.
const LAUNCH_ARGS = process.argv.slice(2);
const MCP_MODE = startsServer(LAUNCH_ARGS, process.env, !process.stdout.isTTY && !process.stdin.isTTY);

// HTTPS_PROXY / HTTP_PROXY / NO_PROXY apply to every CLI command (setup, auth, doctor, run), not only the server.
await configureProxy();

// Fire update check in background (non-blocking). Never in MCP mode — it writes to stdout.
const updateCheckPromise: Promise<string | null> = MCP_MODE ? Promise.resolve(null) : checkForUpdate();

const program = new Command();

program
  .name('nowaikit')
  .description('The Most Comprehensive ServiceNow AI Toolkit')
  .version(CLI_VERSION)
  .addHelpText('before', '')
  .addHelpText('beforeAll', () => {
    cliBanner();
    return '';
  });

// ─── setup ────────────────────────────────────────────────────────────────────
program
  .command('setup')
  .description('Interactive setup wizard — connect to ServiceNow and your AI client')
  .option('--add', 'Add another instance without overwriting existing config')
  .action(async (opts: { add?: boolean }) => {
    await runSetup({ add: opts.add });
  });

// ─── auth ─────────────────────────────────────────────────────────────────────
const auth = program.command('auth').description('Per-user authentication management');

auth
  .command('login')
  .description('Authenticate as yourself — queries run in your own ServiceNow permission context')
  .option('-i, --instance <name>', 'Instance to sign in to (skips the picker)')
  .option('--no-browser', 'Print the sign-in link instead of opening a browser (SSH / headless)')
  .action(async (opts: { instance?: string; browser?: boolean }) => {
    await authLogin({ instance: opts.instance, browser: opts.browser });
    // One-shot command: don't let pooled HTTPS keep-alive sockets hold the terminal open.
    process.exit(process.exitCode ?? 0);
  });

auth
  .command('logout [instanceUrl]')
  .description('Remove stored authentication token')
  .action((instanceUrl?: string) => {
    authLogout(instanceUrl);
  });

auth
  .command('whoami')
  .description('Show which ServiceNow user is currently authenticated')
  .action(() => {
    authWhoami();
  });

auth
  .command('test')
  .description('Validate a connection end-to-end: stored token, a live API call, and OAuth refresh')
  .option('-i, --instance <name>', 'Instance to test (skips the picker)')
  .action(async (opts: { instance?: string }) => {
    await authTest({ instance: opts.instance });
    process.exit(process.exitCode ?? 0);
  });

// Interactive commands print their own output; keep the request logging out of the way unless asked for.
program.hook('preAction', (_cmd, action) => {
  if (['doctor', 'run', 'report', 'capabilities'].includes(action.name()) && !process.env.NOWAIKIT_LOG_LEVEL) {
    process.env.NOWAIKIT_LOG_LEVEL = 'warn';
  }
});

// ─── doctor ───────────────────────────────────────────────────────────────────
program
  .command('doctor')
  .description('Check your whole setup (Node, version, instance, login, roles, AI clients) and show how to fix problems')
  .option('-i, --instance <name>', 'Instance to check (defaults to the default instance)')
  .option('--json', 'Output machine-readable JSON')
  .action(async (opts: { instance?: string; json?: boolean }) => {
    process.exitCode = await runDoctor({ instance: opts.instance, json: opts.json });
  });

// ─── serve / mcp ──────────────────────────────────────────────────────────────
program
  .command('serve')
  .description('Run NowAIKit as an HTTP server (Streamable HTTP MCP at /mcp, REST API at /api, dashboard at /)')
  .option('-p, --port <port>', 'Port to listen on', process.env.PORT || process.env.HTTP_PORT || '3000')
  .option('--host <host>', 'Interface to bind', process.env.HOST || '127.0.0.1')
  .allowUnknownOption(true)
  .action((opts: { port: string; host: string }) => {
    process.env.TRANSPORT = 'http';
    process.env.PORT = String(opts.port);
    process.env.HOST = opts.host;
    process.argv.splice(2, 1);
    import('../server.js').catch((e: unknown) => {
      console.error('nowaikit HTTP server failed to start:', e instanceof Error ? e.message : e);
      process.exit(1);
    });
  });

program
  .command('mcp')
  .description('Run the MCP server over stdio (what AI clients launch). Accepts --allow-write, --persona, --instance, ...')
  .allowUnknownOption(true)
  .action(() => { /* handled before CLI parsing */ });

// ─── instances ────────────────────────────────────────────────────────────────
const instances = program.command('instances').description('Manage configured ServiceNow instances');

instances
  .command('list')
  .description('List all configured instances')
  .action(() => {
    const list = listInstances();
    if (list.length === 0) {
      console.log('');
      console.log(dim('  No instances configured. Run ') + teal('nowaikit setup') + dim(' to add one.'));
      console.log('');
      return;
    }
    console.log('');
    console.log(dim('  ' + '─'.repeat(60)));
    console.log(`  ${dim('NAME'.padEnd(16))} ${dim('URL'.padEnd(36))} ${dim('AUTH')}`);
    console.log(dim('  ' + '─'.repeat(60)));
    for (const inst of list) {
      const envBadge = inst.environment
        ? (inst.environment === 'production'  ? err(' PROD ')
          : inst.environment === 'development' ? success(' DEV  ')
          : inst.environment === 'test'        ? chalk.hex('#FF6B35')(' TEST ')
          : inst.environment === 'staging'     ? navy(' STG  ')
          : dim(' PDI  '))
        : '';
      console.log(
        `  ${teal(inst.name.padEnd(16))} ${bright(inst.instanceUrl.padEnd(36))} ${dim(inst.authMethod)}${envBadge ? ' ' + envBadge : ''}`
      );
      if (inst.group) {
        console.log(`  ${' '.repeat(16)} ${dim('group: ' + inst.group)}`);
      }
    }
    console.log(dim('  ' + '─'.repeat(60)));
    console.log('');
  });

instances
  .command('remove <name>')
  .description('Remove a configured instance')
  .action((name: string) => {
    const removed = removeInstance(name);
    if (removed) {
      console.log(`  ${success('✓')} ${white(`Removed instance "${name}"`)}`);
    } else {
      console.log(`  ${err('✗')} ${white(`Instance "${name}" not found`)}`);
    }
  });

// ─── web ──────────────────────────────────────────────────────────────────────
program
  .command('web')
  .description('Start the NowAIKit web dashboard in your browser')
  .option('-p, --port <port>', 'Port to listen on', '4175')
  .option('--host <host>', 'Host to bind to (use 0.0.0.0 for network)', '127.0.0.1')
  .option('--no-open', 'Do not auto-open browser')
  .action((opts: { port: string; host: string; open: boolean }) => {
    // Locate serve.js relative to this CLI file (dist/cli/index.js -> ../../desktop/serve.js)
    const cliDir = path.dirname(fileURLToPath(import.meta.url));
    const pkgRoot = path.resolve(cliDir, '..', '..');
    const serveJs = path.join(pkgRoot, 'desktop', 'serve.cjs');
    const staticDir = path.join(pkgRoot, 'desktop', 'renderer', 'dist');

    if (!existsSync(serveJs)) {
      console.log('');
      console.log(err('  Web UI server not found.'));
      console.log(dim('  If you installed via npm, make sure you have the latest version:'));
      console.log(teal('    npm install -g nowaikit@latest'));
      console.log('');
      process.exit(1);
    }

    if (!existsSync(staticDir)) {
      console.log('');
      console.log(err('  Web UI assets not found.'));
      console.log(dim('  The web UI may not have been built. If running from source:'));
      console.log(teal('    cd desktop && npm install && npm run build:web'));
      console.log('');
      process.exit(1);
    }

    cliBanner();
    console.log(dim('  Starting web dashboard…'));
    console.log('');

    // On a network address the web server asks for an access token, so pass it one we can open the browser with.
    const exposed = !['127.0.0.1', 'localhost', '::1'].includes(opts.host);
    const webToken = exposed ? (process.env.NOWAIKIT_WEB_TOKEN || randomBytes(24).toString('base64url')) : '';
    const child = spawn('node', [serveJs], {
      stdio: 'inherit',
      env: {
        ...process.env,
        PORT: opts.port,
        HOST: opts.host,
        ...(webToken ? { NOWAIKIT_WEB_TOKEN: webToken } : {}),
      },
    });

    // Auto-open browser after a short delay
    if (opts.open) {
      setTimeout(() => {
        const port = Number.parseInt(String(opts.port), 10);
        if (!Number.isInteger(port) || port < 1 || port > 65535) return;
        const url = `http://localhost:${port}${webToken ? `/?token=${encodeURIComponent(webToken)}` : ''}`;
        try {
          // No shell: the URL is passed as a single argument.
          if (process.platform === 'darwin') execFileSync('open', [url], { stdio: 'ignore' });
          else if (process.platform === 'win32') execFileSync('cmd', ['/c', 'start', '""', url], { stdio: 'ignore' });
          else execFileSync('xdg-open', [url], { stdio: 'ignore' });
        } catch {
          // Browser open failed silently — user can open manually
        }
      }, 1000);
    }

    child.on('exit', (code) => process.exit(code ?? 0));
  });

// ─── shortcuts ────────────────────────────────────────────────────────────────
program
  .command('shortcuts')
  .description('Show all available commands, slash commands, and keyboard shortcuts')
  .action(() => {
    runShortcuts();
  });

// ─── capabilities ─────────────────────────────────────────────────────────────
program
  .command('capabilities')
  .alias('caps')
  .description('List all capabilities (scan / review / build / ops / docs)')
  .option('--json', 'Output the capability list as JSON (name, description, category, arguments)')
  .action(async (options: { json?: boolean }) => {
    const { getCapabilityMeta } = await import('../prompts/index.js');
    const caps = getCapabilityMeta();

    if (options.json) {
      const publicCaps = caps.map(c => ({
        name: c.name,
        description: c.description,
        category: c.category,
        arguments: (c as { arguments?: unknown[] }).arguments || [],
      }));
      console.log(JSON.stringify(publicCaps, null, 2));
      return;
    }
    cliBanner();
    const categories = ['scan', 'review', 'build', 'ops', 'docs'] as const;
    const labels: Record<string, string> = {
      scan: 'Scan & Monitor',
      review: 'Review & Audit',
      build: 'Build & Generate',
      ops: 'Operations',
      docs: 'Documentation',
    };

    for (const cat of categories) {
      const group = caps.filter(c => c.category === cat);
      if (group.length === 0) continue;
      console.log(white(`  ${labels[cat]} (${group.length}):\n`));
      for (const c of group) {
        console.log(`  ${teal('/' + c.name)}`);
        console.log(`  ${dim(c.description)}`);
        console.log('');
      }
    }
    console.log(dim(`  Total: ${caps.length} capabilities\n`));
  });

/** Collect repeatable --arg key=value options into an object. */
function collectArg(value: string, prev: Record<string, string>): Record<string, string> {
  const i = value.indexOf('=');
  if (i <= 0) throw new Error(`--arg expects key=value, got "${value}"`);
  return { ...prev, [value.slice(0, i).trim()]: value.slice(i + 1).trim() };
}

// ─── run (direct mode) ───────────────────────────────────────────────────────
program
  .command('run <capability>')
  .description('Run a capability in direct mode (no MCP client needed — BYOK)')
  .option('-i, --instance <name>', 'ServiceNow instance name')
  .option('-p, --provider <provider>', 'LLM provider: anthropic, openai, ollama, lmstudio')
  .option('-m, --model <model>', 'LLM model name')
  .option('-k, --api-key <key>', 'LLM API key (or set *_API_KEY env var)')
  .option('-o, --output <file>', 'Write output to file')
  .option('-t, --table <table>', 'Target table name')
  .option('-s, --scope <scope>', 'Application scope or scan scope')
  .option('-f, --focus <focus>', 'Review focus: security, performance, all')
  .option('--run-scan <spec>', 'scan-instance: run an Instance Scan first. full, suite:<name|sys_id>, combo:<sys_id>, point:<table>:<sys_id>, apps:<suite>:<scope ids>, update-sets:<suite>:<ids>')
  .option('--scan-result <ref>', 'Instance Scan skills: report on one scan result (sys_id, SR number or progress id)')
  .option('-a, --arg <key=value>', 'Skill argument, repeatable, e.g. --arg incident=INC0010001 --arg change=CHG0030001 --arg operation=insert', collectArg, {})
  .option('--format <format>', 'Output format: md (default), pdf, pptx')
  .option('--brand-company <name>', 'White-label company name for reports')
  .option('--brand-color <hex>', 'White-label accent colour (hex, e.g. #2563EB)')
  .option('--brand-logo <file>', 'PNG logo file for the report cover')
  .action(async (
    capability: string,
    options: { instance?: string; provider?: string; model?: string; apiKey?: string; output?: string; table?: string; scope?: string; focus?: string; runScan?: string; scanResult?: string; arg?: Record<string, string>; format?: string; brandCompany?: string; brandColor?: string; brandLogo?: string }
  ) => {
    cliBanner();

    const ora = (await import('ora')).default;

    // Load stored AI config from instance config (CLI flags override)
    const config = loadConfig();
    const instanceConfig = options.instance
      ? config.instances[options.instance]
      : getDefaultInstance();

    const storedProvider = instanceConfig?.aiProvider;
    const storedModel = instanceConfig?.aiModel;
    const storedApiKey = instanceConfig?.aiApiKey;
    const storedBaseUrl = instanceConfig?.aiBaseUrl;

    // Resolution order: CLI flag > env var > stored config > default
    const provider = (options.provider || process.env.LLM_PROVIDER || storedProvider || 'anthropic') as import('../direct/llm-client.js').LlmProvider;
    // The saved model, key and URL belong to the saved provider. When another provider is chosen
    // (for example -p claude-cli on an instance set up for Ollama), don't pass them along.
    const sameProvider = !storedProvider || provider === storedProvider;
    const model = options.model || (sameProvider ? storedModel : undefined);
    const apiKey = options.apiKey || (sameProvider ? storedApiKey : undefined);
    const baseUrl = sameProvider ? storedBaseUrl : undefined;

    // If no provider configured and no env vars set, show helpful guidance.
    // Keyless providers: local models (Ollama/LM Studio) and the user's own
    // Claude Code / Codex subscription via their CLI.
    const localProviders = ['ollama', 'lmstudio', 'claude-cli', 'codex-cli'];
    if (!localProviders.includes(provider) && !apiKey && !process.env[`${provider.toUpperCase()}_API_KEY`]) {
      console.log('');
      console.log(err('  AI analysis requires an LLM provider. Options:'));
      console.log('');
      console.log(`    ${teal('1.')} Run ${teal('npx nowaikit setup')} to configure ${dim('(Ollama recommended — free, local)')}`);
      console.log(`    ${teal('2.')} Set ${teal('ANTHROPIC_API_KEY')} or ${teal('OPENAI_API_KEY')} environment variable`);
      console.log(`    ${teal('3.')} Use ${teal('--provider ollama')} for local Ollama ${dim('(no API key needed)')}`);
      console.log(`    ${teal('4.')} Use ${teal('--provider claude-cli')} or ${teal('--provider codex-cli')} for your Claude Code / Codex subscription ${dim('(no API key)')}`);
      console.log('');
      process.exit(1);
    }

    const spinner = ora(`Running ${teal(capability)} in direct mode (${provider})...`).start();

    try {
      const { executeDirectly } = await import('../direct/executor.js');

      const args: Record<string, string> = { ...(options.arg || {}) };
      if (options.table) args.table = options.table;
      if (options.scope) args.scope = options.scope;
      if (options.focus) args.focus = options.focus;
      if (options.runScan) args.run_scan = options.runScan;
      if (options.scanResult) args.result = options.scanResult;

      const result = await executeDirectly({
        capability,
        args,
        instance: options.instance,
        llmConfig: {
          provider,
          model,
          apiKey,
          baseUrl,
        },
        output: options.output,
        onProgress: (message) => { spinner.text = `${teal(capability)}: ${message}`; },
      });

      spinner.succeed(`Capability completed (${result.dataGathered} data points gathered)`);

      const reportFormat = options.format?.toLowerCase();
      if (reportFormat === 'pdf' || reportFormat === 'pptx') {
        // Generate branded report
        const reportSpinner = ora(`Generating ${reportFormat.toUpperCase()} report...`).start();
        try {
          const { generateReport } = await import('../reports/index.js');
          const config = loadConfig();
          const instConfig = options.instance
            ? config.instances[options.instance]
            : getDefaultInstance();
          const instName = options.instance || config.defaultInstance || 'instance';

          // White-label branding from CLI flags (env vars are applied inside generateReport).
          let brand: import('../reports/types.js').BrandOverrides | undefined;
          if (options.brandCompany || options.brandColor || options.brandLogo) {
            let logoBase64: string | undefined;
            if (options.brandLogo) {
              try {
                if (options.brandLogo.startsWith('http://') || options.brandLogo.startsWith('https://')) {
                  const res = await fetch(options.brandLogo);
                  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
                  const contentType = res.headers.get('content-type') || '';
                  if (!contentType.includes('image/')) {
                    throw new Error(`Invalid content-type: ${contentType} (expected an image)`);
                  }
                  const contentLength = parseInt(res.headers.get('content-length') || '0', 10);
                  if (contentLength > 5 * 1024 * 1024) {
                    throw new Error(`Logo exceeds maximum size of 5MB (${Math.round(contentLength / 1024 / 1024)}MB)`);
                  }
                  const arrayBuffer = await res.arrayBuffer();
                  if (arrayBuffer.byteLength > 5 * 1024 * 1024) {
                    throw new Error('Logo exceeds maximum size of 5MB');
                  }
                  logoBase64 = Buffer.from(arrayBuffer).toString('base64');
                } else {
                  const { readFileSync } = await import('fs');
                  logoBase64 = readFileSync(options.brandLogo).toString('base64');
                }
              } catch (e) {
                console.error(err(`\n  Could not read logo: ${options.brandLogo} (${e instanceof Error ? e.message : 'unknown error'})`));
              }
            }
            brand = { company: options.brandCompany, accentColor: options.brandColor, logoBase64 };
          }

          const reportResult = await generateReport(result.content, reportFormat, {
            title: (await import('../prompts/index.js')).getCapabilityMeta().find((m) => m.name === capability)?.title
              || capability.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
            instanceUrl: instConfig?.instanceUrl || '',
            instanceName: instName,
            capability,
            outputDir: options.output ? undefined : undefined,
            brand,
          });

          // If -o flag specified, use that as output path (copy, so it also works across disks).
          const moveTo = async (from: string, to: string) => {
            const { renameSync, copyFileSync, unlinkSync } = await import('fs');
            try { renameSync(from, to); } catch { copyFileSync(from, to); unlinkSync(from); }
          };
          let register = reportResult.registerPaths;
          if (options.output) {
            await moveTo(reportResult.filePath, options.output);
            if (register) {
              const base = options.output.replace(/\.(pdf|pptx)$/i, '');
              const moved = { csv: `${base}.findings.csv`, json: `${base}.findings.json` };
              await moveTo(register.csv, moved.csv);
              await moveTo(register.json, moved.json);
              register = moved;
            }
            reportSpinner.succeed(`Report saved to ${white(options.output)} (${Math.round(reportResult.sizeBytes / 1024)} KB)`);
          } else {
            reportSpinner.succeed(`Report saved to ${white(reportResult.filePath)} (${Math.round(reportResult.sizeBytes / 1024)} KB)`);
          }
          if (register) console.log(`  ${dim('Findings register:')} ${register.csv}  ${dim('and')} ${register.json}`);
        } catch (reportError) {
          reportSpinner.fail('Report generation failed');
          console.error(err(`\n  ${reportError instanceof Error ? reportError.message : 'Unknown error'}`));
          // Still output the markdown as fallback
          console.log('\n' + result.content);
        }
      } else if (options.output) {
        const { writeFileSync: writeFile } = await import('fs');
        writeFile(options.output, result.content);
        console.log(`\n  ${success('✓')} Output written to ${white(options.output)}`);
      } else {
        console.log('\n' + result.content);
      }

      if (result.usage) {
        console.log(dim(`\n  Model: ${result.model} | Input: ${result.usage.input_tokens} tokens | Output: ${result.usage.output_tokens} tokens`));
      }
    } catch (error) {
      spinner.fail('Execution failed');
      console.error(err(`\n  ${error instanceof Error ? error.message : 'Unknown error'}`));
      process.exit(1);
    }
  });

// ─── report (convenience alias for run --format) ────────────────────────────
program
  .command('report <capability>')
  .description('Generate a branded report — shortcut for `run <capability> --format pdf`')
  .option('-i, --instance <name>', 'ServiceNow instance name')
  .option('-p, --provider <provider>', 'LLM provider: anthropic, openai, ollama, lmstudio')
  .option('-m, --model <model>', 'LLM model name')
  .option('-k, --api-key <key>', 'LLM API key')
  .option('-o, --output <file>', 'Output file path')
  .option('-t, --table <table>', 'Target table name')
  .option('-s, --scope <scope>', 'Application scope or scan scope')
  .option('--run-scan <spec>', 'scan-instance: run an Instance Scan first (see run --help)')
  .option('--scan-result <ref>', 'Instance Scan skills: report on one scan result')
  .option('-a, --arg <key=value>', 'Skill argument, repeatable, e.g. --arg incident=INC0010001', collectArg, {})
  .option('--format <format>', 'Output format: pdf (default), pptx', 'pdf')
  .option('--brand-company <name>', 'White-label company name for reports')
  .option('--brand-color <hex>', 'White-label accent colour (hex, e.g. #2563EB)')
  .option('--brand-logo <file>', 'PNG logo file for the report cover')
  .action(async (capability: string, options: any) => {
    // Delegate to `run` with format defaulting to pdf
    const args = ['run', capability];
    if (options.instance) args.push('-i', options.instance);
    if (options.provider) args.push('-p', options.provider);
    if (options.model) args.push('-m', options.model);
    if (options.apiKey) args.push('-k', options.apiKey);
    if (options.output) args.push('-o', options.output);
    if (options.table) args.push('-t', options.table);
    if (options.scope) args.push('-s', options.scope);
    if (options.runScan) args.push('--run-scan', options.runScan);
    if (options.scanResult) args.push('--scan-result', options.scanResult);
    for (const [k, v] of Object.entries((options.arg || {}) as Record<string, string>)) args.push('--arg', `${k}=${v}`);
    if (options.brandCompany) args.push('--brand-company', options.brandCompany);
    if (options.brandColor) args.push('--brand-color', options.brandColor);
    if (options.brandLogo) args.push('--brand-logo', options.brandLogo);
    args.push('--format', options.format || 'pdf');
    await program.parseAsync(['node', 'nowaikit', ...args]);
  });

// ─── update ─────────────────────────────────────────────────────────────────
program
  .command('update')
  .description('Update NowAIKit to the latest version')
  .action(async () => {
    cliBanner();
    const latest = await checkForUpdate();
    if (!latest) {
      console.log(`\n  ${success('✓')} You're on the latest version (${CLI_VERSION}).\n`);
      return;
    }
    console.log(`\n  ${chalk.hex('#FF6B35')(`Updating ${CLI_VERSION} → ${latest}`)}`);
    await installUpdate(latest);
    console.log('');
  });

if (MCP_MODE) {
  // Launched as an MCP server by a client. Start the stdio server (keeps the process alive).
  // console.error goes to stderr, so stdout stays clean for the JSON-RPC protocol.
  if (LAUNCH_ARGS[0] === 'mcp') process.argv.splice(2, 1); // `nowaikit mcp [flags]` → same as the bare launch
  import('../server.js').catch((e: unknown) => {
    console.error('nowaikit MCP server failed to start:', e instanceof Error ? e.message : e);
    process.exit(1);
  });
} else {
  // Await the background update check, offer a single yes/no update, then run the CLI.
  updateCheckPromise
    .then((latest) => maybePromptUpdate(latest))
    .catch(() => { /* never block the CLI on the update flow */ })
    .finally(() => {
      program.parseAsync(process.argv).catch((e: unknown) => {
        console.error(err('Error:'), e instanceof Error ? e.message : e);
        process.exit(1);
      });
    });
}
