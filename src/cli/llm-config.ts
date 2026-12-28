/** Which AI provider a direct run uses: the CLI flag, then the environment, then what "nowaikit setup" saved. */
import type { LlmConfig, LlmProvider } from '../direct/llm-client.js';
import type { InstanceConfig } from './config-store.js';

/** Providers that need no API key: local models, and the user's own Claude Code or Codex subscription. */
const KEYLESS = ['ollama', 'lmstudio', 'claude-cli', 'codex-cli'];

export function resolveLlm(
  options: { provider?: string; model?: string; apiKey?: string },
  saved: InstanceConfig | undefined,
  env: Record<string, string | undefined> = process.env,
): { config: LlmConfig; ready: boolean } {
  const provider = (options.provider || env['LLM_PROVIDER'] || saved?.aiProvider || 'anthropic') as LlmProvider;
  // The saved model, key and URL belong to the saved provider. When another provider is chosen
  // (for example -p claude-cli on an instance set up for Ollama), don't pass them along.
  const same = !saved?.aiProvider || provider === saved.aiProvider;
  const config = {
    provider,
    model: options.model || (same ? saved?.aiModel : undefined),
    apiKey: options.apiKey || (same ? saved?.aiApiKey : undefined),
    baseUrl: same ? saved?.aiBaseUrl : undefined,
  } as LlmConfig;
  return { config, ready: KEYLESS.includes(provider) || !!config.apiKey || !!env[`${provider.toUpperCase()}_API_KEY`] };
}
