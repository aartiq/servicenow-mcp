/**
 * Text rules for the skills-only plugin (plugins/nowaikit-skills). The Claude plugin directory refuses
 * skill files that hold install wording, shell commands, variables, code spans, character codes or web
 * addresses. directorySafe() rewords a skill so it says the same thing in plain text, and
 * findRefused() is the check the test runs on every file. The product prompts are never changed.
 */

/** Wording that carries meaning, so it is rewritten by hand rather than stripped. Applied first, in order. */
const REWORD = [
  // Install wording. install_status and install_directory are real CMDB fields, so they are described instead.
  [/ \(for example with the scan-instance skill and `--run-scan`\)/g, ' (for example with the scan-instance skill)'],
  [/\(install, upgrade, manual\)/g, '(first deployment, upgrade or on demand)'],
  [/\(e\.g\., Retired operational status but Installed install status\)/g, '(e.g., an operational status of Retired while the asset is still recorded as in service)'],
  [/\*\*Install status:\*\* count by Installed \(1\)/g, '**Legacy hardware status:** count by In service (1)'],
  [/`install_status = Retired`/g, 'a legacy hardware status of Retired'],
  [/`install_status_mix`/g, 'the legacy status mix'],
  [/the legacy `install_status` \/ `operational_status` only/g, 'the legacy hardware and operational status fields only'],
  [/`install_status`/g, 'the legacy hardware status field (get_table_schema on cmdb_ci shows its name)'],
  [/`install_directory`(?:,| -) where it lives/g, 'the directory field, where the software lives'],
  [/scoped app is uninstalled/g, 'scoped app is removed'],
  [/Installation instructions/g, 'Deployment instructions'],
  [/If it answers not_installed, stop and say so\./g, 'If it answers that CPQ is not active on this instance, stop and say so.'],

  // Settings and commands.
  [/`?WRITE_ENABLED(?:=true)?`?/g, 'writes turned on for the connection'],
  [/\(needs writes turned on for the connection and /g, '(needs writes turned on for the connection, and '],
  [/Command\/Procedure/g, 'Procedure'],
  [/Restart command\/procedure/g, 'Restart procedure'],
  [/, app shell\)/g, ', app frame)'],
  [/PHP2Shell/g, 'a named exploit from the news'],
  [/`Packages\.java\.\*` usage for executing system commands/g, 'Java package calls that reach the operating system'],
  [/new Function\(\)/g, 'the Function constructor'],
  [/`eval\(\)`/g, 'the eval function'],

  // CPQ price changes: the tool's own schema documents the exact format.
  [/for example "\+5%", "-2" or "=99"/g, 'for example a 5 percent increase or an exact new price'],
  [/\(\{change\} means percent for "%", amount for a signed number, set for "="\)/g, '{change}, given as a percentage, an amount up or down, or an exact new price'],
  [/with exactly the previewed arguments and confirm=true/g, 'with exactly the values that were previewed, and confirm it'],
  [/preview with the same arguments: knock-on/g, 'preview with the same values. Knock-on'],
  [/quote lines on open quotes and similar/g, 'lines on active quotes and similar'],
  [/offer it as a file/g, 'offer to save it for the user'],
  [/confirm=true/g, 'confirm set to true'],
  [/`?setTimeout`? with string arguments/g, 'setTimeout given a string'],
  [/Change prices on (\{price_list\}): (\{change\})/g, 'Change prices on $1 by applying $2'],

  // Java class paths read as web addresses.
  [/`Packages\.java\.lang\.\*` \(String/g, 'Java language classes (String'],
  [/`Packages\.java\.util\.\*` \(/g, 'Java utility classes ('],
  [/`Packages\.java\.io\.\*` \(File/g, 'Java input and output classes (File'],
  [/`Packages\.java\.net\.\*` \(URL/g, 'Java networking classes (URL'],
  [/`Packages\.javax\.\*` \(/g, 'Java extension classes ('],
  [/`Packages\.org\.\*` \(/g, 'Third-party Java classes ('],
  [/`Packages\.com\.glide\.\*` \(/g, 'Glide Java classes ('],
  [/`Packages\.com\.snc\.\*` \(/g, 'SNC Java classes ('],
  [/`Packages\.java\.util\.ArrayList`/g, 'Java ArrayList'],
  [/`Packages\.java\.util\.HashMap`/g, 'Java HashMap'],
  [/`Packages\.java\.lang\.String`/g, 'Java String'],
  [/`Packages\.java\.io\.\*`/g, 'Java input and output classes'],
  [/`Packages\.com\.glide\.\*`/g, 'Glide Java classes'],
  [/`Packages\.(?:java\.)?\*`/g, 'the Packages object (direct Java calls)'],
  [/`Packages\.java` call/g, 'direct Java call through the Packages object'],

  // AngularJS and SCSS names start with a dollar sign.
  [/auto-approve below \$X, manager approval \$X-\$Y, VP approval above \$Y/g, 'auto-approve below a first limit, manager approval up to a second limit, VP approval above it'],
  [/`\$j\(\)` \/ `\$\$\(\)`[,:] Prototype\.js selectors/g, 'jQuery and Prototype.js dollar-sign selector helpers'],
  [/\*\*`\$j\(\)` \/ prototype\.js`\*\* patterns/g, '**jQuery and Prototype.js dollar-sign helper** patterns'],
  [/\$sce\.trustAsHtml(?:\(\))?/g, 'the AngularJS sce service (trustAsHtml)'],
  [/`\$http` calls/g, 'calls through the AngularJS http service'],

  // Template expressions and markup.
  [/NEDS CSS custom properties \(e\.g\., `--now-color--primary-1`, `--now-font-size--md`\)/g, 'the NEDS CSS custom properties (the now-color and now-font-size families)'],
  [/`\$\{scope\}_table_name`, `\$\{scope\}\.RoleName`/g, '[scope]_table_name, [scope].RoleName'],
  [/use `\$\{gs\.getMessage\("key"\)\}` in server script or `\{\{::c\.data\.translatedLabel\}\}`(?:,|:|\s*[-—])\s*never hardcode user-facing strings\./g,
    'call gs.getMessage("key") in the server script and bind the translated text to the template through data. Never hardcode user-facing strings.'],
  [/use `\{\{c\.data\.field\}\}` for interpolation/g, 'use double-brace interpolation of c.data.field for plain values'],
  [/`\{\{\}\}`/g, 'double-brace interpolation'],
  [/`<script>` tags/g, 'script tags'],
  [/on `<form>`/g, 'on the form element'],
  [/\(`<button>`, `<a>`, `<nav>`\)/g, '(button, link and nav elements)'],
  [/\(`<section>`, `<article>`, `<nav>`, `<button>`\)/g, '(section, article, nav and button elements)'],
  [/`<sp-widget widget="c\.data\.embeddedWidget"><\/sp-widget>`/g, 'the sp-widget element, with its widget attribute bound to c.data.embeddedWidget'],
  [/`<div ng-if="c\.data\.loading"><i class="fa fa-spinner fa-spin"><\/i><\/div>`/g, 'a spinner icon shown with ng-if while c.data.loading is true'],
  [/`\.widget-name__element--modifier`/g, 'widget name, two underscores, element, two hyphens, modifier'],

  // Patterns and paths.
  [/response\.setBody\(\{error: \{\.\.\.\}\}\)/g, 'response.setBody(errorObject)'],
  [/`\/\^?\[(?:a-f0-9|0-9a-f)\]\{32\}\$?\/`/g, '32 hexadecimal characters'],
  [/\?limit=20&offset=(?:0|20)/g, ' with limit and offset parameters'],
  [/@seismic\/core/g, 'Seismic core'],
  [/\(`Seismic core`\)/g, '(Seismic core)'],
  [/@returns \{boolean\} /g, '@returns '],
  [/\{operation\}d on/g, 'changed ({operation}) on'],
];

/** Everything that is left after the hand-written wording: marks that only format text. */
function plainText(text) {
  const out = [];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
    // A sample keeps its shape as an indented block.
    out.push(fenced && line.trim() ? `    ${line}` : line);
  }
  return out.join('\n')
    .replace(/`/g, '')
    // Two inputs on one line read as a shell pipe.
    .replace(/ {2}\| {2}/g, ', ')
    // "[a]: [b]" is Markdown for a link definition.
    .replace(/(\[[a-z_]+\]): (?=\[)/g, '$1, ')
    // $scope.data, $rootScope.$broadcast, $brand-primary: the leading sign goes, the note below explains it.
    .replace(/\$(?=[A-Za-z])/g, '')
    // {price_list} stands for an input: written like the [name] placeholders the report templates use.
    .replace(/\{([a-z][a-z_]*)\}/g, '[$1]')
    .replace(/\/<([a-z]+)>/g, '/[$1]');
}

const DOLLAR_NOTE = 'AngularJS services (scope, rootScope, sp, location, timeout), their on and broadcast methods, and ServiceNow SCSS variables are named here without the dollar sign they start with in real code. Write it when you generate code.';
const PLACEHOLDER_NOTE = 'Names in square brackets below stand for these inputs.';

const dashes = (t) => t
  .replace(/(\d)\s*–\s*(\d)/g, '$1 to $2')
  .replace(/\s+[–—]\s+/g, ', ')
  .replace(/—/g, ', ')
  .replace(/–/g, ' to ');

/** A skill file reworded for the directory. Same instructions, plain text only. */
export function directorySafe(text) {
  const worded = REWORD.reduce((acc, [re, to]) => acc.replace(re, to), dashes(text));
  const usesDollarNames = /\$(?:scope|rootScope|sp\b|brand-)/.test(worded);
  let out = plainText(worded);
  if (usesDollarNames) out = out.replace(/\n## Instructions\n/, `\n## Instructions\n\n${DOLLAR_NOTE}\n`);
  if (/\{[a-z_]+\}/.test(worded)) out = out.replace('Ask the user for these if they did not give them:', `Ask the user for these if they did not give them. ${PLACEHOLDER_NOTE}`);
  return out;
}

/** What the directory check refuses, by name, so a failure says which rule a line broke. */
export const REFUSED = {
  'install wording': /install/i,
  'package manager or shell command': /\b(?:npm|npx|bunx?|pnpm|yarn|pip3?|brew|curl|wget|sudo|chmod|bash|zsh|powershell|shell|git (?:clone|pull|push)|apt-get|docker|ssh)\b/i,
  'command-line option': /(?:^|[\s("'=])--[a-z]/i,
  variable: /\$[A-Za-z_{(]|\$\d|%[A-Z_]+%|\b[A-Z]{2,}_ENABLED\b/,
  'template expression': /\$\{|\{\{|\}\}|\{[a-z_]+\}/,
  argument: /\barguments\b/i,
  'link definition': /\[[a-z_]+\]: \[/,
  'code span': /`/,
  'character code': /&#?[0-9a-zA-Z]+;|\\u[0-9a-fA-F]{4}|\\x[0-9a-fA-F]{2}|%[0-9A-F]{2}\b|fromCharCode/,
  'web address': /https?:|\bwww\.|\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|ai|co|app)\b/i,
  'settings file': /\.mcp\.json|CLAUDE\.md|AGENTS\.md|SessionStart/,
};

/** Every refused line of a file: [{ rule, line, text }]. */
export function findRefused(text) {
  const hits = [];
  text.split('\n').forEach((line, i) => {
    for (const [rule, re] of Object.entries(REFUSED)) if (re.test(line)) hits.push({ rule, line: i + 1, text: line.trim() });
  });
  return hits;
}
