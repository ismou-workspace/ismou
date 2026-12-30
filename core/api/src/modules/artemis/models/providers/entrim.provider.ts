import { createOpenAI } from '@ai-sdk/openai';
import { type KnownModel, ModelProvider } from '../model-provider';

/** The base URL of Entrim AI's OpenAI-compatible API. */
const ENTRIM_API_URL = 'https://api.entrim.ai/v1';

/** Entrim AI: hosts DeepSeek models behind an OpenAI-compatible API. */
export class EntrimProvider extends ModelProvider {
  readonly id = 'entrim';
  readonly name = 'Entrim AI';
  protected readonly modelsUrl = `${ENTRIM_API_URL}/models`;
  protected readonly known: readonly KnownModel[] = [
    {
      id: 'deepseek-v4.1-flash-1214',
      reasoningLevels: ['low', 'high', 'max'],
      name: 'DeepSeek V4.1 Flash 1214',
      role: 'chat',
      price: { input: 0.21, output: 1.05, cachedInput: 0.03 },
      pricedOn: '2026-12-30',
    },
  ];

  chat(apiKey: string, modelId: string) {
    return createOpenAI({ apiKey, baseURL: ENTRIM_API_URL, fetch: this.fetch })(modelId);
  }
}
