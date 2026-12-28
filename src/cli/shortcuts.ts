/**
 * `nowaikit shortcuts` — print all available commands and keyboard shortcuts
 * in a nicely formatted table.
 */
import chalk from 'chalk';
import { skillGroups } from './skill-list.js';

// Brand colors (matches nowaikit.com — teal/navy palette)
const teal   = chalk.hex('#00D4AA');
const bright = chalk.hex('#00B899');
const dim    = chalk.gray;
const white  = chalk.bold;
const subtle = chalk.dim;
const gray   = chalk.hex('#8B949E');
const accent = teal;
const brand  = teal;

function divider(): void {
  console.log(dim('  ' + '─'.repeat(62)));
}

function sectionHeader(title: string): void {
  console.log('');
  console.log(`  ${accent('▸')} ${white(title)}`);
  console.log('');
}

function row(left: string, right: string, leftWidth = 28): void {
  // Strip ANSI for padding calculation
  // eslint-disable-next-line no-control-regex
  const stripped = left.replace(/\x1B\[[0-9;]*m/g, '');
  const pad = Math.max(0, leftWidth - stripped.length);
  console.log(`    ${left}${' '.repeat(pad)} ${dim(right)}`);
}

export function runShortcuts(): void {
  console.log('');
  console.log(teal.bold('  ███╗  ██╗ ██████╗ ██╗    ██╗') + '   ' + gray(' █████╗ ██╗') + '   ' + teal.bold('██╗  ██╗██╗████████╗'));
  console.log(teal.bold('  ████╗ ██║██╔═══██╗██║    ██║') + '   ' + gray('██╔══██╗██║') + '   ' + teal.bold('██║ ██╔╝██║╚══██╔══╝'));
  console.log(teal.bold('  ██╔██╗██║██║   ██║██║ █╗ ██║') + '   ' + gray('███████║██║') + '   ' + teal.bold('█████╔╝ ██║   ██║'));
  console.log(teal.bold('  ██║╚████║██║   ██║██║███╗██║') + '   ' + gray('██╔══██║██║') + '   ' + teal.bold('██╔═██╗ ██║   ██║'));
  console.log(teal.bold('  ██║ ╚███║╚██████╔╝╚███╔███╔╝') + '   ' + gray('██║  ██║██║') + '   ' + teal.bold('██║  ██╗██║   ██║'));
  console.log(teal.bold('  ╚═╝  ╚══╝ ╚═════╝  ╚══╝╚══╝') + '   ' + gray('╚═╝  ╚═╝╚═╝') + '   ' + teal.bold('╚═╝  ╚═╝╚═╝   ╚═╝') + '  ' + teal('✦'));
  console.log('');
  console.log(`  ${white('Now') + teal.bold('AI') + white('Kit')}  ${dim('—')} ${subtle('All Commands & Shortcuts')}`);
  console.log('');
  divider();

  // ── Slash commands (type / in your AI client) ──────────────────────────────
  sectionHeader('Slash Commands  ' + dim('(type / in your AI client)'));

  const slashCommands: [string, string][] = [
    ['/morning-standup',   'Daily briefing: P1s, SLA breaches, pending changes'],
    ['/my-tickets',        'All open work items assigned to you'],
    ['/p1-alerts',         'Active Priority 1 incidents'],
    ['/my-changes',        'Pending change requests'],
    ['/knowledge-search',  'Search the knowledge base'],
    ['/create-incident',   'Guided incident creation'],
    ['/sla-breaches',      'Records currently breaching SLA'],
    ['/ci-health',         'CMDB CI health check'],
    ['/run-atf',           'Trigger an ATF test suite'],
    ['/switch-instance',   'Switch to a different ServiceNow instance'],
    ['/deploy-updateset',  'Preview and commit an Update Set'],
  ];

  for (const [cmd, desc] of slashCommands) {
    row(brand(cmd), desc);
  }

  // ── Terminal commands ───────────────────────────────────────────────────────
  sectionHeader('Terminal Commands  ' + dim('(run from your shell)'));

  const termCommands: [string, string][] = [
    ['nowaikit run <capability>',   'Run an AI capability directly (BYOK)'],
    ['nowaikit report <skill>',     'Run a skill and save a branded PDF or PowerPoint'],
    ['nowaikit schedule',           'Run a scan or review every day or week'],
    ['nowaikit standards',          'Your team\'s naming and coding rules'],
    ['nowaikit web',                'Open the NowAIKit web dashboard'],
    ['nowaikit caps',               'List all capabilities'],
    ['nowaikit shortcuts',          'Show this help'],
    ['nowaikit setup',              'Interactive setup wizard'],
    ['nowaikit doctor',             'Check the instance, login, roles and AI clients'],
    ['nowaikit update',             'Update to the newest version'],
    ['nowaikit serve',              'Start the HTTP server'],
    ['nowaikit mcp',                'Start the MCP server for an AI client'],
    ['nowaikit setup --add',        'Add another ServiceNow instance'],
    ['nowaikit instances list',     'List all configured instances'],
    ['nowaikit instances remove',   'Remove a configured instance'],
    ['nowaikit auth login',         'Per-user OAuth login'],
    ['nowaikit auth logout',        'Remove stored authentication token'],
    ['nowaikit auth whoami',        'Show current authenticated user'],
    ['nowaikit auth test',          'Test the saved connection'],
  ];

  for (const [cmd, desc] of termCommands) {
    row(accent(cmd), desc, 36);
  }

  // ── @ Resource mentions ─────────────────────────────────────────────────────
  sectionHeader('@ Resource Mentions  ' + dim('(type @ in your AI client)'));

  const resources: [string, string][] = [
    ['@my-incidents',   'Open incidents assigned to you'],
    ['@open-changes',   'Change requests pending approval'],
    ['@sla-breaches',   'Records breaching SLA'],
    ['@instance:info',  'Current instance metadata'],
    ['@ci:{name}',      'CMDB CI lookup  (e.g. @ci:web-prod-01)'],
    ['@kb:{title}',     'KB article search  (e.g. @kb:VPN-setup)'],
  ];

  for (const [res, desc] of resources) {
    row(teal(res), desc);
  }

  // ── Keyboard shortcuts (NowAIKit web dashboard) ─────────────────────────────
  sectionHeader('Keyboard Shortcuts  ' + dim('(NowAIKit web dashboard)'));

  const keys: [string, string][] = [
    ['Ctrl+K  /  Cmd+K',    'Command palette'],
    ['Ctrl+/',              'Toggle sidebar'],
    ['Ctrl+Enter',          'Send message'],
    ['Ctrl+Shift+N',        'New conversation'],
    ['Escape',              'Close dialog / cancel'],
  ];

  for (const [key, desc] of keys) {
    row(bright(key), desc);
  }

  // ── Capability categories ───────────────────────────────────────────────────
  sectionHeader('Apex AI Skills  ' + dim('(nowaikit run <skill>)'));

  for (const { label, names } of skillGroups()) {
    console.log(`    ${white(`${label} (${names.length})`)}`);
    for (let i = 0; i < names.length; i += 3) console.log(`      ${brand(names.slice(i, i + 3).join(', '))}`);
  }

  console.log('');
  divider();
  console.log('');
  console.log(`  ${dim('Full capability list:')} ${brand('nowaikit caps')}`);
  console.log(`  ${dim('Documentation:     ')} ${accent('https://nowaikit.com/docs')}`);
  console.log('');
}
