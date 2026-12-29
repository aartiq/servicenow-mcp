#!/usr/bin/env node
/**
 * Extract all tool definitions to a static JSON manifest.
 * Run after `npm run build` in root: node scripts/extract-tools.mjs
 * Output: dist/tools-manifest.json, and the desktop app's offline tool list
 */
import { pathToFileURL } from 'url';
import { join, dirname } from 'path';
import { existsSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const distTools = join(__dirname, '..', 'dist', 'tools', 'index.js');

const { getTools } = await import(pathToFileURL(distTools).href);
const { tiersFor } = await import(pathToFileURL(join(dirname(distTools), 'tiers.js')).href);
const tools = getTools();
process.env.NOWAIKIT_APEX_ENABLED = 'true';
const { getCapabilities } = await import(pathToFileURL(join(dirname(distTools), '..', 'prompts', 'index.js')).href);
const capabilities = (await getCapabilities()).map(({ name, title, description, category, arguments: inputs, recommendedTools }) => ({ name, title, description, category, inputs: inputs ?? [], tools: recommendedTools ?? [] }));

const manifest = tools.map(t => ({
  name: t.name,
  description: t.description,
  inputSchema: t.inputSchema,
}));

const outPath = join(__dirname, '..', 'dist', 'tools-manifest.json');
writeFileSync(outPath, JSON.stringify(manifest, null, 2));
console.log(`Extracted ${manifest.length} tools → dist/tools-manifest.json`);

// The desktop app shows this list when no server is behind it, so it must never fall behind the engine
const appList = join(__dirname, '..', 'desktop', 'renderer', 'src', 'tools-data.ts');
if (existsSync(appList)) {
  writeFileSync(appList, `// Written by scripts/extract-tools.mjs on every build. Do not edit by hand.

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: string;
    properties: Record<string, any>;
    required: string[];
  };
}

/** What each tool needs switched on, from the table the server enforces. A tool that is not here only reads. */
export const TOOL_TIERS: Record<string, string[]> = ${JSON.stringify(Object.fromEntries(tools.map((t) => [t.name, tiersFor(t.name)]).filter(([, need]) => need.some((n) => n !== 'read'))))};

export interface Capability {
  name: string;
  title: string;
  description: string;
  category: 'scan' | 'review' | 'build' | 'ops' | 'docs';
  inputs: Array<{ name: string; description: string; required?: boolean }>;
  tools: string[];
}

/** The AI capabilities the server offers as prompts. */
export const CAPABILITIES: Capability[] = ${JSON.stringify(capabilities)};

export const TOOL_DEFINITIONS = ${JSON.stringify(manifest)} as unknown as ToolDefinition[];
`);
}
