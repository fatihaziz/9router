import { expect, test } from 'bun:test';
import { streamGoogleGeminiCli } from '../../omp-v19-plan-save-candidate/packages/ai/src/providers/google-gemini-cli';
import type { FetchImpl } from '../../omp-v19-plan-save-candidate/packages/ai/src/types';
import { buildModel } from '../../omp-v19-plan-save-candidate/packages/catalog/src/build';

const canary = 'OMP_PARENT_CONTEXT_CANARY';
const model = buildModel({
  id: 'gemini-3-flash', name: 'Fixture', provider: 'google-antigravity', api: 'google-gemini-cli',
  baseUrl: 'https://daily-cloudcode-pa.googleapis.com', reasoning: false, input: ['text'],
  cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}, contextWindow: 200_000, maxTokens: 8192,
});

for (const supplied of [false, true]) {
  test(`native generation fetch ${supplied ? 'carries supplied system text' : 'does not invent the synthetic sentinel'}`, async () => {
    const version = process.env.PI_AI_ANTIGRAVITY_VERSION;
    process.env.PI_AI_ANTIGRAVITY_VERSION = '2.19.1';
    const requests: {url: string; headers: Headers; body: string}[] = [];
    const capture: FetchImpl = async (input, init) => {
      const request = new Request(input, init);
      const body = await request.text();
      requests.push({url: request.url, headers: request.headers, body});
      const sse = 'data: {"response":{"candidates":[{"content":{"parts":[{"text":"Fixture complete."}]},"finishReason":"STOP"}]}}\n\n';
      return new Response(sse, {headers: {'Content-Type': 'text/event-stream'}});
    };
    try {
      const result = await streamGoogleGeminiCli(model, {
        ...(supplied ? {systemPrompt: [canary]} : {}),
        messages: [{role: 'user', content: 'Synthetic task', timestamp: 1}],
      }, {
        apiKey: JSON.stringify({token: 'synthetic-key', projectId: 'synthetic-project'}), fetch: capture,
        antigravityEndpointMode: 'daily', maxHttpAttempts: 1,
      }).result();
      expect(result.stopReason).toBe('stop');
      expect(requests).toHaveLength(1);
      const [request] = requests;
      expect(new URL(request.url).pathname).toBe('/v1internal:streamGenerateContent');
      expect(request.url).not.toContain(canary);
      expect(JSON.stringify([...request.headers])).not.toContain(canary);
      const payload = JSON.parse(request.body);
      expect(payload.request.contents[0].parts[0].text).toBe('Synthetic task');
      if (supplied) expect(payload.request.systemInstruction.parts).toContainEqual({text: canary});
      else expect(request.body).not.toContain(canary);
    } finally {
      if (version === undefined) delete process.env.PI_AI_ANTIGRAVITY_VERSION;
      else process.env.PI_AI_ANTIGRAVITY_VERSION = version;
    }
  });
}
