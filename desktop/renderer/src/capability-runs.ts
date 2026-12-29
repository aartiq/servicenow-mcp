/**
 * AI capability runs. They live outside the screen, so a run carries on while the user looks at something
 * else, and the finished reports are kept on this computer.
 */
import { useSyncExternalStore } from 'react';
import type { AppInstance, AppSettings } from './App.js';
import { api } from './api.js';
import { installedModels, localName, pickInstalled, type LocalProvider } from './local-models';
import { callProviderApi, selectRelevantTools, type ChatMessage } from './pages/Chat.js';
import type { Capability } from './tools-data';

export interface CapabilityRun {
  id: string;
  capability: string;
  title: string;
  instance: string;
  startedAt: string;
  status: 'running' | 'done' | 'error';
  steps: string[];
  report?: string;
  error?: string;
}

const KEY = 'nowaikit_capability_runs';
const KEEP = 20;
const MAX_ROUNDS = 30;

function load(): CapabilityRun[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '[]') as CapabilityRun[];
    return saved.map(r => (r.status === 'running' ? { ...r, status: 'error', error: 'The app was closed before this finished.' } : r));
  } catch { return []; }
}

let runs: CapabilityRun[] = load();
const listeners = new Set<() => void>();
const stopped = new Set<string>();

function set(next: CapabilityRun[]): void {
  runs = next.slice(0, KEEP);
  try { localStorage.setItem(KEY, JSON.stringify(runs)); } catch { /* storage full: still shown until the app closes */ }
  listeners.forEach(l => l());
}
const patch = (id: string, change: Partial<CapabilityRun>): void => set(runs.map(r => (r.id === id ? { ...r, ...change } : r)));

export const useRuns = (): CapabilityRun[] => useSyncExternalStore(cb => { listeners.add(cb); return () => { listeners.delete(cb); }; }, () => runs);
export const removeRun = (id: string): void => set(runs.filter(r => r.id !== id));
export function stopRun(id: string): void {
  stopped.add(id);
  api.stopChat(id);
  patch(id, { status: 'error', error: 'Stopped.' });
}

const textOf = (m?: ChatMessage): string => (Array.isArray(m?.content) ? m.content.map(c => (c.type === 'text' ? c.text : '')).join('\n').trim() : '');
const stepsOf = (msgs: ChatMessage[]): string[] => msgs.flatMap(m => (Array.isArray(m.content) ? m.content.flatMap(c => (c.type === 'tool_use' ? [c.name] : [])) : []));

/** What stops a capability from running, in words for the user. Empty when it can run. */
export function aiProblem(settings: AppSettings): string {
  const p = settings.activeProvider;
  const saved = settings.providers[p];
  const ready = p === 'ollama' || p === 'lmstudio' || Boolean(saved?.apiKey) || (p === 'anthropic' && saved?.authMethod === 'login');
  return ready ? '' : 'Choose an AI provider in Settings first.';
}

export async function startRun(cap: Capability, args: Record<string, string>, settings: AppSettings, instance: AppInstance): Promise<void> {
  const id = `${cap.name}-${Date.now()}`;
  set([{ id, capability: cap.name, title: cap.title, instance: instance.name, startedAt: new Date().toISOString(), status: 'running', steps: [] }, ...runs]);
  const fail = (error: string): void => { if (!stopped.has(id)) patch(id, { status: 'error', error }); };

  // The Claude CLI calls the tools itself, so its steps arrive on their own.
  const steps: string[] = [];
  const unfollow = api.onChatStep?.((runId, tool) => { if (runId === id && !stopped.has(id)) { steps.push(tool); patch(id, { steps: [...steps] }); } });

  try {
    const provider = settings.activeProvider;
    const saved = settings.providers[provider];
    let model = settings.model;
    if (provider === 'ollama' || provider === 'lmstudio') {
      const found = await installedModels(provider as LocalProvider, saved?.baseUrl);
      model = pickInstalled(found.models, model);
      if (!model) return fail(`${localName(provider as LocalProvider)} ${found.running ? 'has no model to work with.' : "isn't running on this computer."}`);
    }

    const [prompt, all] = await Promise.all([api.getPrompt(cap.name, args), api.listTools()]);
    if (!prompt.text) return fail(prompt.error ?? 'The capability could not be loaded.');

    // The tools the capability names come first, then the closest matches for what it is about.
    const named = all.filter(t => cap.tools.includes(t.name));
    const others = selectRelevantTools(all.filter(t => !cap.tools.includes(t.name)), `${cap.title} ${cap.description} ${Object.values(args).join(' ')}`);
    const tools = [...named, ...others].slice(0, 100);

    const result = await callProviderApi(
      provider, saved?.apiKey ?? '', model, [{ role: 'user', content: prompt.text }], tools,
      msgs => { if (!stopped.has(id) && !steps.length) patch(id, { steps: stepsOf(msgs) }); },
      saved?.baseUrl, saved?.authMethod, instance.url,
      { maxRounds: MAX_ROUNDS, stopped: () => stopped.has(id), runId: id },
    );
    if (result.error) return fail(result.error);
    const report = textOf(result.messages?.at(-1));
    if (!report) return fail('The AI finished without a report. Try again, or choose a stronger model in Settings.');
    if (!stopped.has(id)) patch(id, { status: 'done', report });
  } catch (e) {
    fail(e instanceof Error ? e.message : 'The run failed');
  } finally {
    unfollow?.();
  }
}
