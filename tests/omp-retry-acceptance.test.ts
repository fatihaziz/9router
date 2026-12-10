import { expect, test } from 'bun:test';
import { Agent } from '../../omp-v19-plan-save-candidate/packages/agent/src/agent';
import { streamOpenAICompletions } from '../../omp-v19-plan-save-candidate/packages/ai/src/providers/openai-completions';
import type { Model } from '../../omp-v19-plan-save-candidate/packages/ai/src/types';
import { Settings } from '../../omp-v19-plan-save-candidate/packages/coding-agent/src/config/settings';
import { ModelRegistry } from '../../omp-v19-plan-save-candidate/packages/coding-agent/src/config/model-registry';
import { AgentSession, type AgentSessionEvent } from '../../omp-v19-plan-save-candidate/packages/coding-agent/src/session/agent-session';
import { AuthStorage } from '../../omp-v19-plan-save-candidate/packages/coding-agent/src/session/auth-storage';
import { SessionManager } from '../../omp-v19-plan-save-candidate/packages/coding-agent/src/session/session-manager';
import { getBundledModel } from '../../omp-v19-plan-save-candidate/packages/catalog/src/models';
import { TempDir } from '../../omp-v19-plan-save-candidate/packages/utils/src/index';
import { join } from 'node:path';

for (const status of [503, 429]) {
  test(`9Router HTTP ${status} with 900s Retry-After settles without retry or fallback`, async () => {
    const inherited = getBundledModel('openai', 'gpt-4o-mini');
    if (!inherited) throw new Error('missing completions fixture model');
    const model = { ...inherited, provider:'9router', id:'ag/gemini-4-neon-high', api:'openai-completions', baseUrl:'https://router.invalid/v1' } satisfies Model<'openai-completions'>;
    const scratch = TempDir.createSync('9router-retry-fixture-');
    const auth = await AuthStorage.create(join(scratch.path(), 'auth.db'));
    auth.keys.setRuntime('9router', 'synthetic-key');
    const settings = Settings.isolated({ 'retry.enabled':true, 'retry.maxRetries':3, 'retry.maxDelayMs':300_000, 'retry.modelFallback':false, 'retry.fallbackChains':{}, 'compaction.enabled':false });
    let requests=0;
    const fetch = async (request: RequestInfo | URL) => {
      expect(new URL(request instanceof Request ? request.url : request).hostname).toBe('router.invalid');
      requests++;
      return Response.json({error: status === 503 ? { message:'[antigravity/gemini-4-neon-high] [429]: RESOURCE_EXHAUSTED (reset after 15m)' } : { message:'antigravity model temporarily rate limited (reset after 15m)', type:'rate_limit_error', code:'rate_limit_exceeded' }}, {status, headers:{'Retry-After':'900'}});
    };
    const agent = new Agent({
      getApiKey: async () => 'synthetic-key',
      initialState:{model, systemPrompt:['Fixture only'], tools:[], messages:[]},
      streamFn:(_, context, options) => streamOpenAICompletions(model,context,{...options,apiKey:'synthetic-key',fetch,maxHttpAttempts:1}),
    });
    const session = new AgentSession({agent,settings,sessionManager:SessionManager.inMemory(),modelRegistry:new ModelRegistry(auth,join(scratch.path(),'models.yml'))});
    const events: AgentSessionEvent[]=[];
    session.subscribe(e => events.push(e));
    try {
      await session.prompt('Synthetic turn');
      await session.waitForIdle();
      expect(requests).toBe(1);
      expect(events.filter(e => e.type==='retry_fallback_applied' || e.type==='auto_retry_start')).toEqual([]);
      expect(events.filter(e => e.type === 'auto_retry_end')).toEqual([expect.objectContaining({success:false,finalError:expect.stringContaining('900000ms wait, exceeds retry.maxDelayMs (300000ms)')})]);
    } finally {
      await session.dispose();
      auth.close();
      scratch.removeSync();
    }
  }, 5000);
}
