/**
 * The models a local AI app really has. Ollama and LM Studio can only run what is installed on this
 * computer, so the picker asks them instead of offering a fixed list.
 */
export type LocalProvider = 'ollama' | 'lmstudio';
export interface ModelChoice { value: string; label: string }
export interface LocalModels { running: boolean; models: ModelChoice[] }

const DEFAULT_URL: Record<LocalProvider, string> = { ollama: 'http://localhost:11434', lmstudio: 'http://localhost:1234' };
const LIST_PATH: Record<LocalProvider, string> = { ollama: '/api/tags', lmstudio: '/v1/models' };

export const localName = (provider: LocalProvider): string => (provider === 'ollama' ? 'Ollama' : 'LM Studio');

/** Read the names out of an Ollama or LM Studio answer. Embedding models cannot chat, so they are left out. */
export function parseLocalModels(provider: LocalProvider, body: unknown): ModelChoice[] {
  const data = (body ?? {}) as { models?: Array<{ name?: string }>; data?: Array<{ id?: string }> };
  const names = provider === 'ollama' ? (data.models ?? []).map(m => m.name) : (data.data ?? []).map(m => m.id);
  return names.filter((n): n is string => Boolean(n) && !/embed/i.test(n as string)).map(n => ({ value: n, label: n.replace(/:latest$/, '') }));
}

/** Keep the chosen model when it is installed, then the saved one, then the first there is. */
export function pickInstalled(models: ModelChoice[], current: string, saved?: string): string {
  const has = (v?: string): boolean => models.some(m => m.value === v);
  return has(current) ? current : has(saved) ? (saved as string) : models[0]?.value ?? '';
}

export async function installedModels(provider: LocalProvider, baseUrl?: string): Promise<LocalModels> {
  const direct = `${(baseUrl || DEFAULT_URL[provider]).replace(/\/+$/, '')}${LIST_PATH[provider]}`;
  // The web version goes through its own server. The desktop app has no such path and asks directly.
  const tries: Array<() => Promise<Response>> = [() => fetch(direct, { signal: AbortSignal.timeout(4000) })];
  if (window.location.protocol.startsWith('http')) {
    tries.unshift(() => fetch(`/api/ai/${provider}${LIST_PATH[provider]}`, { signal: AbortSignal.timeout(4000), headers: { 'X-NowAIKit-Proxy': '1' } }));
  }
  for (const attempt of tries) {
    try {
      const res = await attempt();
      if (res.ok) return { running: true, models: parseLocalModels(provider, await res.json()) };
    } catch { /* not reachable this way */ }
  }
  return { running: false, models: [] };
}
