import { describe, expect, it } from 'vitest';
import { parseLocalModels, pickInstalled } from '../../desktop/renderer/src/local-models.js';

describe('local models in the desktop app', () => {
  it('lists what Ollama has installed and leaves embedding models out', () => {
    const found = parseLocalModels('ollama', { models: [{ name: 'qwen3.6:27b' }, { name: 'llama3.3:latest' }, { name: 'nomic-embed-text:latest' }] });
    expect(found).toEqual([{ value: 'qwen3.6:27b', label: 'qwen3.6:27b' }, { value: 'llama3.3:latest', label: 'llama3.3' }]);
  });
  it('reads the LM Studio list and survives an odd answer', () => {
    expect(parseLocalModels('lmstudio', { data: [{ id: 'gemma-4-12b' }, {}] })).toEqual([{ value: 'gemma-4-12b', label: 'gemma-4-12b' }]);
    expect(parseLocalModels('ollama', null)).toEqual([]);
  });
  it('never offers a model that is not installed', () => {
    const models = [{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }];
    expect(pickInstalled(models, 'b', 'a')).toBe('b');
    expect(pickInstalled(models, 'gone', 'b')).toBe('b');
    expect(pickInstalled(models, 'gone', 'also-gone')).toBe('a');
    expect(pickInstalled([], 'gone')).toBe('');
  });
});
