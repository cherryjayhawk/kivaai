import OpenAI from 'openai';

let _client: OpenAI | null = null;

/**
 * Singleton OpenAI client.
 */
export function getOpenAIClient(): OpenAI {
  if (!_client) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error('Missing OPENAI_API_KEY environment variable');
    }
    _client = new OpenAI({ apiKey });
  }
  return _client;
}

/**
 * Get the model to use for a tenant based on their plan.
 */
export function tenantModel(plan: string): string {
  switch (plan) {
    case 'enterprise':
    case 'pro':
      return 'gpt-4o';
    case 'starter':
    case 'free':
    default:
      return 'gpt-4o-mini';
  }
}
