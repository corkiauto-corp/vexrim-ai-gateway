import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../deploy/key-billing/provider-quota.js', import.meta.url), 'utf8');
const cc = { base_url: 'https://api.commandcode.ai/provider/v1', auth_index: 'fixture', type: 'openai-compatibility' };
const resetAt = Date.now() + 3600000;
const credits = { windowLimits: {
  fiveHour: { cap: 12, used: 7, resetAt },
  weekly: { cap: 50, used: 30.9, resetAt },
} };
function load(bindings = {}) {
  return vm.runInNewContext(`${source}\n;({ccWindows, quotaPercent, isCommandCode, loadProviderQuotas})`, {
    URL, URLSearchParams, AUTH_QUOTA_TIMEOUT_MS: 65000, locale: () => 'zh-CN', currentRole: 'admin', sessionGeneration: 1,
    StaleRequestError: class extends Error {}, AuthError: class extends Error {}, ...bindings,
  });
}

test('only the admin analysis page owns the overview, before the historical charts', () => {
  const patch = readFileSync(new URL('../deploy/key-billing/panel.patch', import.meta.url), 'utf8');
  const added = patch.split('\n').filter(line => line.startsWith('+')).join('\n');
  assert.match(added, /id="tab-analysis"[\s\S]*id="provider-quotas"[\s\S]*id="analysis-body"/);
  assert.doesNotMatch(patch, /web\/keys\.js|tab-keys/);
  assert.match(added, /sections: account \? \[\] : .*showProviderQuotas/);
});

test('direct analysis login loads once without API Key data; filters, chart rerenders and concurrent clicks reuse it', async () => {
  const requests = [], paints = [], pending = [];
  const ctx = vm.createContext({ URLSearchParams, currentRole:'admin', currentTab:'analysis', sessionGeneration:1,
    resources:{admin:{currency:{value:null}}}, analysisQueries:{admin:{value:null}}, locale: () => 'zh-CN',
    pages:{admin:{analysis:{sections:[{displayed:['cached view']}]}}},
    guard: fn => pending.push(fn()), $: () => ({replaceChildren(){}}),
    plugin: async (_,url) => { requests.push(url); return { files:[], providers:[] }; }, paints,
  });
  vm.runInContext(source + '\npaintProviderQuotas = () => paints.push(1);', ctx);
  ctx.showProviderQuotas();
  assert.equal(requests.length, 0);
  ctx.analysisQueries.admin.value = { summary: {} };
  ctx.showProviderQuotas();
  ctx.showProviderQuotas(true);
  await Promise.all(pending);
  assert.equal(requests.length, 2);
  ctx.analysisQueries.admin.value = { summary: {requests: 7} };
  ctx.showProviderQuotas();
  await Promise.all(pending);
  assert.equal(requests.length, 2);
  ctx.showProviderQuotas(true);
  await Promise.all(pending);
  assert.equal(requests.length, 4);
  ctx.clearProviderQuotas();
  assert.equal(ctx.pages.admin.analysis.sections[0].displayed, null);
  ctx.showProviderQuotas();
  await Promise.all(pending);
  assert.equal(requests.length, 6);
  ctx.clearProviderQuotas();
  ctx.currentRole='account';
  ctx.showProviderQuotas();
  assert.equal(requests.length, 6);
});

test('5h and weekly use separate caps; reset timestamps are milliseconds', () => {
  const { ccWindows, quotaPercent } = load();
  const [short, weekly] = ccWindows(credits);
  assert.equal(quotaPercent(short).toFixed(1), '41.7');
  assert.equal(quotaPercent(weekly).toFixed(1), '38.2');
  assert.equal(Date.parse(short.reset_at), resetAt);
  assert.equal(weekly.window_seconds, 604800);
});

test('zero, missing, and elapsed windows are distinct; never infer a new quota after reset', () => {
  const { ccWindows, quotaPercent } = load();
  const rows = ccWindows({windowLimits:{weekly:{cap:10, used:15}, fiveHour:{cap:0, used:0}}});
  assert.equal(rows.length, 1);
  assert.equal(quotaPercent(rows[0]), 0);
  assert.equal(ccWindows({windowLimits:{weekly:{cap:10,used:null}}}).length, 0);
  assert.equal(quotaPercent({ remaining_percent: 0 }), 0);
  assert.equal(quotaPercent({ remaining_percent: null }), null);
  assert.equal(quotaPercent({ remaining_percent: 4, reset_at: '2020-01-01T00:00:00Z' }), null);
  assert.equal(quotaPercent({ remaining_percent: 97, usage: { tokens: 1 } }), 97);
});

test('an arbitrary hostname, provider name or disabled credential never selects CommandCode', () => {
  const { isCommandCode } = load();
  assert.ok(isCommandCode(cc));
  for (const variant of [{base_url:'http://api.commandcode.ai/provider/v1'}, {base_url:'https://api.commandcode.ai.example/provider/v1'},
    {auth_index:''}, {disabled:true}, {type:'other'}, {base_url:'https://example.org',name:'commandcode2'}]) {
    assert.ok(!isCommandCode({...cc,...variant}));
  }
});

test('a failing provider cannot erase valid Codex windows; no inference, write or reset routes', async () => {
  const calls = [];
  const file = {category:'codex', auth_index:'abc', quota_supported:true, quota:{quota:[{ remaining_percent:97 }]}};
  const {loadProviderQuotas} = load({
    plugin: async (method,path) => {
      calls.push(`${method} ${path.split('?')[0]}`);
      if(path.startsWith('/auth-files/quota?')) return {quota:[{remaining_percent:95}]};
      return path.startsWith('/auth-files?') ? {files:[file]} : {providers:[cc]};
    },
    upstreamBalanceJSON: async (provider,url) => { calls.push(url); throw new Error('sensitive'); },
  });
  const rows = await loadProviderQuotas(false);
  assert.equal(rows[0].windows[0].remaining_percent, 97);
  assert.equal(rows[1].failed, true);
  assert.ok(!JSON.stringify(rows).includes('sensitive'));
  assert.deepEqual(calls.sort(), ['GET /ai-providers','GET /auth-files','https://api.commandcode.ai/alpha/billing/credits']);
  assert.equal((await loadProviderQuotas(true))[0].windows[0].remaining_percent, 95);
  assert.ok(calls.includes('GET /auth-files/quota'));
});

test('native balances stay in their own currencies and only refresh on demand', async () => {
  const balance = { balances: [{ currency: 'CNY', amount: 7 }] };
  let requests = 0;
  const {loadProviderQuotas} = load({
    plugin: async (_,path) => path.startsWith('/auth-files?') ? {files:[]} : {providers:[{name:'deepseek',balance}]},
    aiBalanceUpstream: () => ({ host:'api.deepseek.com', read: call => call('/user/balance') }),
    upstreamBalanceJSON: async (_,url) => { requests++; assert.equal(url,'https://api.deepseek.com/user/balance'); return balance.balances; },
  });
  assert.equal((await loadProviderQuotas(false))[0].balance.balances[0].amount, 7);
  assert.equal(requests, 0);
  assert.equal((await loadProviderQuotas(true))[0].balance.balances[0].currency, 'CNY');
  assert.equal(requests, 1);
});

test('a slow upstream does not block the first quota; aliases for the same credential are deduplicated', async () => {
  let resolve, calls = 0;
  const pending = new Promise(done => { resolve = done; });
  const {loadProviderQuotas} = load({
    plugin: async (_,path) => path.startsWith('/auth-files?') ? {files:[{category:'codex',quota:{quota:[]}}]} : {providers:[cc,cc]},
    upstreamBalanceJSON: async () => { calls++; return pending; },
  });
  const partial = [];
  const result = loadProviderQuotas(false, rows => partial.push(rows.length));
  await new Promise(done => setImmediate(done));
  assert.deepEqual(partial, [1]);
  resolve(credits);
  assert.equal((await result).length, 2);
  assert.equal(calls, 1);
});

test('auth list, drawer and quota cards share the name rule, and edits invalidate the analysis cache', () => {
  const patch = readFileSync(new URL('../deploy/key-billing/panel.patch', import.meta.url), 'utf8');
  assert.match(patch, /web\/auth-files\.js[\s\S]*\+.*label: authFileDisplayName[\s\S]*\+.*text: authFileDisplayName\(file\)/);
  assert.match(patch, /web\/auth-drawer\.js[\s\S]*\+.*text: authFileDisplayName\(file\)/);
  assert.match(patch, /\+.*Object\.hasOwn\(changes, "note"\)\) clearProviderQuotas\(\)/);
  assert.match(source, /const name = authFileDisplayName\(file\)/);
});

test('OAuth cards use the configured note, then the auth-file title, then the provider fallback', async () => {
  const {loadProviderQuotas} = load({
    plugin: async (_,path) => path.startsWith('/auth-files?') ? {files:[
      {category:'codex',note:' admin@example.com+gpt+codex ',title:'Original account',quota:{quota:[]}},
      {category:'codex',note:' ',title:' Original account ',quota:{quota:[]}},
      {category:'codex',quota:{quota:[]}},
      {category:'claude',quota:{quota:[]}},
    ]} : {providers:[]},
  });
  assert.deepEqual(Array.from(await loadProviderQuotas(false), row => row.name), [
    'admin@example.com+gpt+codex', 'Original account', 'GPT · Codex', 'claude',
  ]);
});

test('no management calls on member page', async () => {
  let count = 0;
  const {loadProviderQuotas} = load({currentRole:'account', plugin(){ count++; }});
  await loadProviderQuotas(true);
  assert.equal(count, 0);
});
