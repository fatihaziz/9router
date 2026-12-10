import {test, expect, vi} from 'vitest';
const fx=vi.hoisted(()=>({credentials:vi.fn(()=>{throw Error('credential lookup forbidden')}), settings:{comboStrategy:'fallback'},core:vi.fn(()=>{throw Error('upstream forbidden')})}));
vi.mock('open-sse/index.js',()=>({}));
vi.mock('@/lib/localDb',()=>({getSettings:async()=>fx.settings,getModelAliases:async()=>({privatealias:'ag/gemini-test'}),getComboByName:async name=>name==='chain'?{models:['ag/gemini-test','privatealias']}:null,getProviderNodes:async()=>[]}));
vi.mock('@/sse/services/auth.js',()=>({extractApiKey:()=>null,isValidApiKey:()=>true,getProviderCredentials:fx.credentials,markAccountUnavailable:vi.fn(),clearAccountError:vi.fn()}));
vi.mock('@/sse/services/keyAccess.js',()=>({getKeyAccessContext:async()=>null,enforceKeyAccess:async()=>null,filterAdapterModels:async(_,a)=>a}));
vi.mock('@/sse/services/tokenRefresh.js',()=>({checkAndRefreshToken:fx.core,updateProviderCredentials:vi.fn()}));
vi.mock('open-sse/handlers/chatCore.js',()=>({handleChatCore:fx.core}));
vi.mock('open-sse/handlers/imageGenerationCore.js',()=>({handleImageGenerationCore:fx.core}));
vi.mock('open-sse/handlers/imageProviders/index.js',()=>({getImageAdapter:fx.core}));
vi.mock('open-sse/handlers/systemoneCore.js',()=>({handleSystemoneCore:fx.core}));
vi.mock('@/lib/usageDb.js',()=>({saveRequestUsage:vi.fn()}));
vi.mock('@/lib/headroom/detect',()=>({DEFAULT_HEADROOM_URL:''}));
vi.mock('@/lib/pxpipe/loader.js',()=>({getTransform:vi.fn()}));
vi.mock('@/lib/pxpipe/events.js',()=>({appendPxpipeEvent:vi.fn()}));
vi.mock('open-sse/services/projectId.js',()=>({getProjectIdForConnection:fx.core}));
const {handleChat}=await import('../../src/sse/handlers/chat.js');const {handleImageGeneration}=await import('../../src/sse/handlers/imageGeneration.js');
for(const [kind,handler] of [['chat/completions',handleChat],['images/generations',handleImageGeneration]]) for(const stream of [true,false]) for(const model of ['ag/gemini-test','privatealias','chain']) test(`${kind}: ${model}, stream=${stream}`,async()=>{
 const network=vi.fn(()=>{throw Error('network forbidden')}); vi.stubGlobal('fetch',network);
 try{const response=await handler(new Request(`http://fixture.invalid/v1/${kind}`,{method:'POST',headers:{'content-type':'application/json','x-9router-exclude-provider':'antigravity',accept:stream?'text/event-stream':'application/json'},body:JSON.stringify({model,stream,prompt:'explicit fixture',messages:[{role:'user',content:'explicit fixture'}]})}));
 expect(response.status).toBeGreaterThanOrEqual(400);expect(await response.text()).toContain('Provider excluded by client policy');expect(fx.credentials).not.toHaveBeenCalled();expect(fx.core).not.toHaveBeenCalled();expect(network).not.toHaveBeenCalled();}finally{vi.unstubAllGlobals()}
});
test('smart selector cannot forward prompt state through an excluded router alias',async()=>{
 const {resolveSmartChoice}=await import('../../src/sse/services/systemoneRouter.js');
 const selected=await resolveSmartChoice({body:{prompt:'synthetic parent canary'},models:['one','two'],routerModel:'privatealias',excludedProvider:'antigravity'});
 expect(selected).toBeNull();expect(fx.credentials).not.toHaveBeenCalled();expect(fx.core).not.toHaveBeenCalled();
});
