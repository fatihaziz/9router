import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({ rows: [], core: vi.fn(), usage: vi.fn() }));
vi.mock('open-sse/index.js', () => ({}));
vi.mock('@/lib/localDb', () => ({
  getSettings: async () => ({}), getProviderConnections: async ({provider}) => fx.rows.filter(r => r.provider === provider),
  updateProviderConnection: async (id, patch) => Object.assign(fx.rows.find(r => r.id === id), patch), validateApiKey: vi.fn(), getProxyPools: vi.fn(),
}));
vi.mock('@/lib/network/connectionProxy', () => ({ resolveConnectionProxyConfig: async () => ({}), pickProxyPoolId: vi.fn() }));
vi.mock('@/shared/constants/providers.js', () => ({ resolveProviderId: p => p, FREE_PROVIDERS: {} }));
vi.mock('open-sse/services/usage/google.js', () => ({ getAntigravityUsage: fx.usage }));
vi.mock('open-sse/handlers/chatCore.js', () => ({ handleChatCore: fx.core }));
vi.mock('@/sse/services/model.js', () => ({ getModelInfo: async s => { const [provider, model] = s.split('/'); return {provider, model}; }, getComboModels: async () => null }));
vi.mock('@/sse/services/keyAccess.js', () => ({getKeyAccessContext: async () => null, enforceKeyAccess: async () => null, filterAdapterModels: async (_, a) => a}));
vi.mock('open-sse/services/combo.js', () => ({detectRequiredCapabilities: () => [], handleComboChat: vi.fn(), handleFusionChat: vi.fn()}));
vi.mock('open-sse/services/capacityAdapter.js', () => ({augmentModelsWithCapacityAdapter: a => a, withCapacityAdapterStripping: vi.fn(), getActiveAdapterStrategy: vi.fn()}));
vi.mock('open-sse/utils/bypassHandler.js', () => ({handleBypassRequest: () => null}));
vi.mock('open-sse/utils/sessionManager.js', () => ({resolveSessionIdentity: () => null}));
vi.mock('open-sse/translator/formats.js', () => ({detectFormatByEndpoint: () => 'openai'}));
vi.mock('@/lib/headroom/detect', () => ({DEFAULT_HEADROOM_URL: ''}));
vi.mock('@/lib/pxpipe/loader.js', () => ({getTransform: vi.fn()}));
vi.mock('@/lib/pxpipe/events.js', () => ({appendPxpipeEvent: vi.fn()}));
vi.mock('@/sse/services/tokenRefresh.js', () => ({checkAndRefreshToken: async (_, c) => c, updateProviderCredentials: vi.fn()}));
vi.mock('open-sse/services/projectId.js', () => ({getProjectIdForConnection: vi.fn()}));
vi.mock('@/sse/services/systemoneRouter.js', () => ({resolveSmartChoice: vi.fn()}));

const {handleChat} = await import('../../src/sse/handlers/chat.js');
const {getAntigravityQuotaCache} = await import('../../src/sse/services/antigravityQuota.js');
const m = 'gemini-4-neon-high';
const clock = Date.parse('2026-11-22T00:00:00Z');
const iso = sec => new Date(clock + sec*1000).toISOString();
const row = (id, provider='antigravity') => ({id, provider, projectId:'fixture', isActive:true});
const post = (provider='antigravity') => handleChat(new Request('http://fixture.invalid/v1/chat/completions', {
  method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({model:`${provider}/${m}`, messages:[{role:'user',content:'fixture'}]}),
}));
const ok = ({connectionId}) => ({success:true,response:new Response(connectionId)});
const blocked = () => ({success:false, status:429, error:'[429]: RESOURCE_EXHAUSTED', response:Response.json({error:{code:429,status:'RESOURCE_EXHAUSTED'}},{status:429})});
const cached = (id, seconds) => getAntigravityQuotaCache().set(id, {[m]:{remainingPercentage:0,resetAt:iso(seconds)}});

beforeEach(() => {
  vi.useFakeTimers({toFake:['Date']}); vi.setSystemTime(clock);
  vi.stubGlobal('fetch', () => { throw new Error('test forbids network'); });
  fx.rows=[]; fx.core.mockReset().mockImplementation(ok); fx.usage.mockReset().mockRejectedValue(new Error('unexpected quota read'));
  getAntigravityQuotaCache().clear();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('client-visible model cooldown', () => {
  it('reports 429 on the triggering request and cached retry, then serves at expiry', async () => {
    fx.rows=[row('trigger')]; fx.core.mockImplementationOnce(blocked);
    fx.usage.mockResolvedValue({quotas:{[m]:{remainingPercentage:0,resetAt:iso(900)}}});
    for (const elapsed of [0,1]) {
      vi.setSystemTime(clock+elapsed*1000);
      const response=await post();
      expect.soft(response.status).toBe(429);
      expect.soft((await response.json()).error).toMatchObject({type:'rate_limit_error',code:'rate_limit_exceeded'});
      expect(response.headers.get('retry-after')).toBe(String(900-elapsed));
      expect(fx.core).toHaveBeenCalledTimes(1);expect(fx.usage).toHaveBeenCalledTimes(1);
    }
    vi.setSystemTime(clock+900_000);const recovered=await post();expect(recovered.status).toBe(200);expect(await recovered.text()).toBe('trigger');expect(fx.core).toHaveBeenCalledTimes(2);
  });
  it('reports the local breaker deadline, not the reset of an optimistic quota reading', async () => {
    const account = 'breaker-http';
    fx.rows = [row(account)];
    fx.usage.mockResolvedValue({quotas: {[m]: {remainingPercentage: 90, resetAt: iso(3600)}}});
    fx.core.mockImplementationOnce(blocked).mockImplementationOnce(blocked).mockImplementationOnce(blocked);
    for (const elapsed of [0, 23]) {
      vi.setSystemTime(clock + elapsed * 1000);
      await post();
    }
    for (const [elapsed, remaining] of [[44, 900], [45, 899]]) {
      vi.setSystemTime(clock + elapsed * 1000);
      const response = await post();
      expect.soft(response.status).toBe(429);
      expect.soft(response.headers.get('retry-after')).toBe(String(remaining));
      expect.soft((await response.json()).error).toMatchObject({type: 'rate_limit_error', code: 'rate_limit_exceeded'});
      expect(fx.core).toHaveBeenCalledTimes(3);
    }
    vi.setSystemTime(clock + 944_000);
    const recovered = await post();
    expect(recovered.status).toBe(200);
    expect(await recovered.text()).toBe(account);
    expect(fx.core).toHaveBeenCalledTimes(4);
  });
  it('selects the first eligible model account, not a timer for an unrelated model', async () => {
    fx.rows=[row('earlier'),{...row('later'),modelLock_other:iso(2)}];cached('earlier',900);cached('later',1200);
    const r=await post();expect.soft(r.status).toBe(429);expect(r.headers.get('retry-after')).toBe('900');expect(fx.core).not.toHaveBeenCalled();
    vi.setSystemTime(clock+900_000);expect(await (await post()).text()).toBe('earlier');
  });
  it('sends only to a healthy sibling and does not block a different provider', async () => {
    fx.rows=[row('limited'),row('healthy'),row('other','openai')];cached('limited',900);
    expect(await (await post()).text()).toBe('healthy');expect(await (await post('openai')).text()).toBe('other');
    expect(fx.core.mock.calls.map(([args])=>args.connectionId)).toEqual(['healthy','other']);
  });
  it.each([false,true])('keeps outage status when at least one account has a nonquota lock (mixed: %s)',async mixed => {
    fx.rows=[{...row('outage'),[`modelLock_${m}`]:iso(30),errorCode:503,lastError:'unavailable'}];
    if(mixed){fx.rows.push(row('throttled'));cached('throttled',900);}
    const r=await post();expect(r.status).toBe(503);expect(r.headers.get('retry-after')).toBe('30');expect(fx.core).not.toHaveBeenCalled();
  });
});
