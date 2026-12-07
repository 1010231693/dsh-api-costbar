/**
 * dsh-api-costbar 自测（假 fetch 全桩，不碰网）。
 *
 * 覆盖：pricing 峰谷与价档 / ledger 基线与做差 / pricefetch 两支桩与失败沿用 /
 * vendors 各家余额解析 / account 账号路线全链路（DSH Key 过滤、信封、过期、缓存）/
 * 宿主路由集成（假 ctx + 假 webServer，GET/POST 实跑 handler）。
 *
 * 门槛：node costbar_test.mjs 跑到 #fails=0。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

// 数据目录在 import index.js 之前就定好（Ledger 在模块加载时构造）。
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'costbar-test-'));
process.env.DSH_HOME = TMP;

const { isPeak, nextSwitch, todayKey, priceOf, bestPrice, costOf, pricesText, normModelName } = await import('./lib/pricing.js');
const { Ledger } = await import('./lib/ledger.js');
const { parseDeepSeekPricing, fetchOpenRouterPrices, refreshPriceCache, priceFetchDue, priceRowsOf, loadPriceCache, savePriceCache, priceCacheFile } = await import('./lib/pricefetch.js');
const { VENDORS, vendorOf, matchVendor, isLocalEndpoint, readAccount, errorText } = await import('./lib/vendors.js');
const acctMod = await import('./lib/account.js');
const { dayStartSec, pickDshSeries, sumBuckets, envelopeData, platformGet, readAccountToken, accountState, resetAccountCache } = acctMod;

let passes = 0;
let fails = 0;
function check(name, fn) {
  try { fn(); passes += 1; } catch (e) { fails += 1; console.log(`  ✗ ${name}: ${e.message.split('\n')[0]}`); }
}
async function acheck(name, fn) {
  try { await fn(); passes += 1; } catch (e) { fails += 1; console.log(`  ✗ ${name}: ${String((e && e.message) || e).split('\n')[0]}`); }
}
const ms = (s) => Date.parse(s);

// ---- 桩数据 ----
const DS_HTML = '<html><body><script>var junk=1;</script><style>.a{color:red}</style>'
  + '<div> 模型 deepseek-flash deepseek-v4-pro BASE </div>'
  + '<div>百万tokens输入（缓存命中） 空闲时段 0.02元 0.15元 高峰时段 0.04元 0.3元</div>'
  + '<div>百万tokens输入（缓存未命中） 空闲时段 1元 4.5元 高峰时段 2元 9元</div>'
  + '<div>百万tokens输出 空闲时段 4元 13.5元 高峰时段 8元 27元</div></body></html>';
const OR_JSON = {
  data: [
    { id: 'deepseek/deepseek-flash', pricing: { prompt: '0.000002', completion: '0.000008', input_cache_read: '0.00000004', overrides: [{ prompt: '0.000003', completion: '0.000012', input_cache_read: '0.00000006' }] } },
    { id: 'no-price/model' },
  ],
};
const DS_BALANCE = { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '2.71', granted_balance: '0', topped_up_balance: '2.71' }] };
const OR_KEY_NO_LIMIT = { data: { limit: null, limit_remaining: null } };
const OR_CREDITS = { data: { total_credits: '10', total_usage: '4' } };

const NOW = ms('2026-12-07T08:00:00+08:00');   // 周一早上 8 点：闲时
const DS = dayStartSec(NOW);
const SUMMARY = { code: 0, data: { biz_code: 0, biz_data: { normal_wallets: [{ currency: 'CNY', balance: '2.71308946' }], bonus_wallets: [{ currency: 'CNY', balance: '0' }], total_costs: [{ currency: 'CNY', amount: '178.29839494' }] } } };
const PROFILE = { code: 0, data: { biz_code: 0, biz_data: { id: 'u1', email: 'a@b.c', mobile_number: '183******85', id_profile: null } } };
const AMOUNT = {
  code: 0,
  data: {
    biz_code: 0,
    biz_data: {
      start: DS - 29 * 86400, end: DS + 86400, bucket: 86400, models: ['deepseek-flash'],
      series: [
        {
          api_key: { tracking_id: 't1', name: 'DSH接入', sensitive_id: 'sk-x', valid: true, key_type: 'NORMAL' },
          model: 'deepseek-flash',
          buckets: [{ time: DS, usage: { REQUEST: 500, PROMPT_CACHE_MISS_TOKEN: 999999, PROMPT_CACHE_HIT_TOKEN: 999999, RESPONSE_TOKEN: 999999 } }],
        },
        {
          api_key: { tracking_id: 't2', name: 'DeepSeek Harness', sensitive_id: '', valid: true, key_type: 'DSH' },
          model: 'deepseek-flash',
          buckets: [
            { time: DS - 86400, usage: { REQUEST: 5, PROMPT_CACHE_MISS_TOKEN: 100, PROMPT_CACHE_HIT_TOKEN: 1000, RESPONSE_TOKEN: 200 } },
            { time: DS, usage: { REQUEST: 18, PROMPT_CACHE_MISS_TOKEN: 295615, PROMPT_CACHE_HIT_TOKEN: 31646, RESPONSE_TOKEN: 82451 } },
            { time: DS + 86400, usage: { REQUEST: 999, PROMPT_CACHE_MISS_TOKEN: 999, PROMPT_CACHE_HIT_TOKEN: 999, RESPONSE_TOKEN: 999 } },
          ],
        },
      ],
    },
  },
};
const COST = {
  code: 0,
  data: {
    biz_code: 0,
    biz_data: {
      start: DS - 29 * 86400, end: DS + 86400, bucket: 86400, models: ['deepseek-flash'], functions: [],
      data: [{
        currency: 'CNY',
        series: [{
          api_key: { tracking_id: 't1', name: 'DSH接入', key_type: 'NORMAL' }, model: 'deepseek-flash',
          buckets: [{ time: DS, cost: '9.9' }],
        }, {
          api_key: { tracking_id: 't2', name: 'DeepSeek Harness', key_type: 'DSH' }, model: 'deepseek-flash',
          buckets: [{ time: DS - 86400, cost: '0.4' }, { time: DS, cost: '1.25' }],
        }],
      }],
    },
  },
};

/**
 * 按 URL 分发的假 fetch；count 记调用次数。
 * 两个坑踩过：overrides 必须排在 defaults **前面**（按插入序匹配，否则默认表的长前缀
 * 会先命中、override 失效）；桩响应必须带非空 body（platformGet 有 body 空值守卫）。
 */
function makeFetch(overrides = {}) {
  const state = { calls: 0, urls: [] };
  const defaults = {
    'api-docs.deepseek.com': () => ({ text: DS_HTML }),
    'openrouter.ai/api/v1/models': () => ({ json: OR_JSON }),
    'openrouter.ai/api/v1/key': () => ({ json: OR_KEY_NO_LIMIT }),
    'openrouter.ai/api/v1/credits': () => ({ json: OR_CREDITS }),
    'api.deepseek.com/user/balance': () => ({ json: DS_BALANCE }),
    'platform.deepseek.com/api/v0/users/get_user_summary': () => ({ json: SUMMARY }),
    'platform.deepseek.com/auth-api/v0/users/current': () => ({ json: PROFILE }),
    'usage/by_api_key/amount': () => ({ json: AMOUNT }),
    'usage/by_api_key/cost': () => ({ json: COST }),
  };
  // 匹配序：overrides 排前（同键与异键都要压过 defaults），按插入序逐个比。
  const routes = [...Object.entries(overrides), ...Object.entries(defaults)];
  const impl = async (url) => {
    state.calls += 1;
    state.urls.push(String(url));
    for (const [needle, make] of routes) {
      if (String(url).includes(needle)) {
        const body = make();
        return {
          ok: true,
          status: 200,
          body: {},
          text: async () => (body.text !== undefined ? body.text : JSON.stringify(body.json)),
          json: async () => (body.json !== undefined ? body.json : JSON.parse(body.text)),
        };
      }
    }
    return { ok: false, status: 404, body: null, text: async () => '', json: async () => null };
  };
  impl.state = state;
  return impl;
}

// ═══════════════════════ pricing ═══════════════════════
check('todayKey 北京日界', () => {
  assert.equal(todayKey(ms('2026-12-07T00:30:00+08:00')), '2026-12-07');
  assert.equal(todayKey(ms('2026-12-06T23:30:00Z')), '2026-12-07');   // 北京 12-07 07:30
  assert.equal(todayKey(ms('2026-12-06T15:59:00Z')), '2026-12-06');
  assert.equal(todayKey(ms('2026-12-06T16:00:00Z')), '2026-12-07');
});
check('isPeak 峰谷窗口', () => {
  assert.equal(isPeak(ms('2026-12-07T10:00:00+08:00')), true);
  assert.equal(isPeak(ms('2026-12-07T13:00:00+08:00')), false);
  assert.equal(isPeak(ms('2026-12-07T15:00:00+08:00')), true);
  assert.equal(isPeak(ms('2026-12-07T18:00:00+08:00')), false);
  assert.equal(isPeak(ms('2026-12-07T08:59:00+08:00')), false);
  assert.equal(isPeak(ms('2026-12-12T10:00:00+08:00')), false, '周六');
  assert.equal(isPeak(ms('2026-12-07T10:00:00+08:00'), ['2026-12-07']), false, '节假日覆盖');
  assert.equal(isPeak(ms('2026-10-01T10:00:00+08:00')), false, '2026 国庆在内置表里');
  assert.equal(isPeak(ms('2026-10-08T10:00:00+08:00')), true, '2026 国庆后的周四照常峰时');
});
check('nextSwitch 倒计时', () => {
  const a = nextSwitch(ms('2026-12-07T07:33:00+08:00'));
  assert.equal(a.toPeak, true);
  assert.equal(a.label, '1h27m');
  const b = nextSwitch(ms('2026-12-07T10:00:00+08:00'));
  assert.equal(b.toPeak, false);
  assert.equal(b.label, '2h0m');
});
check('normModelName 抹平', () => {
  assert.equal(normModelName('DeepSeek V4 Pro'), 'deepseekv4pro');
  assert.equal(normModelName('deepseek-v4-pro'), 'deepseekv4pro');
});
check('priceOf flash 内置档', () => {
  const p = priceOf('deepseek', 'deepseek-flash');
  assert.equal(p.known, true);
  assert.equal(p.currency, 'CNY');
  assert.deepEqual(p.peak, { input: 2, cache: 0.04, output: 8 });
  assert.deepEqual(p.idle, { input: 1, cache: 0.02, output: 4 });
  assert.equal(p.priceLabel, 'DeepSeek-Flash');
});
check('priceOf v4-pro 与别名', () => {
  const p = priceOf('deepseek', 'DeepSeek V4 Pro');
  assert.equal(p.known, true);
  assert.deepEqual(p.peak, { input: 9, cache: 0.3, output: 27 });
});
check('priceOf 未知模型 known=false', () => {
  assert.equal(priceOf('deepseek', 'mystery-model').known, false);
});
check('bestPrice 回落到默认档并报 label', () => {
  const p = bestPrice('deepseek', 'mystery-model');
  assert.equal(p.known, true);
  assert.equal(p.priceLabel, 'DeepSeek-Flash');
});
check('priceOf 用户行排最前', () => {
  const rows = [{ label: '我的档', models: ['flash'], currency: 'CNY', peak: { input: 5, cache: 0.1, output: 20 } }];
  const p = priceOf('deepseek', 'deepseek-flash', rows);
  assert.equal(p.priceLabel, '我的档');
  assert.equal(p.peak.input, 5);
});
check('costOf 峰闲折算', () => {
  const usage = { uncachedInputTokens: 1e6, cacheReadTokens: 1e6, outputTokens: 1e6 };
  assert.equal(costOf('deepseek', 'deepseek-flash', usage, true), 10.04);
  assert.equal(costOf('deepseek', 'deepseek-flash', usage, false), 5.02);
  assert.equal(costOf('deepseek', 'mystery-model', usage, true), null);
});
check('pricesText 内置两行', () => {
  const text = pricesText('deepseek');
  assert.equal(text.split('\n').length, 2);
  assert.ok(text.includes('DeepSeek-Flash, flash, CNY, 2, 0.04, 8'));
});

// ═══════════════════════ ledger ═══════════════════════
await acheck('ledger 基线/做差/落盘', async () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'ledger-'));
  const costOfStub = (v, m, d) => ((d.outputTokens || 0) / 1e6) * 8;
  const led = new Ledger(dir);
  const sess = (tokens) => [{ id: 's1', vendor: 'deepseek', model: 'deepseek-flash', tokens }];
  const first = led.accrue(sess({ uncachedInputTokens: 5000, cacheReadTokens: 1000, outputTokens: 2000 }), { dayKey: '2026-12-07', costOf: costOfStub });
  assert.equal(first.changed, true);
  assert.equal(first.today.get('deepseek'), undefined, '首见只建基线：连桶都不建');
  assert.equal(first.sessionCost.get('s1'), 0);
  const second = led.accrue(sess({ uncachedInputTokens: 6000, cacheReadTokens: 1000, outputTokens: 4000 }), { dayKey: '2026-12-07', costOf: costOfStub });
  assert.equal(second.today.get('deepseek').cost, 0.016, '差值 2000 输出 × 8/M');
  assert.equal(second.sessionCost.get('s1'), 0.016);
  const third = led.accrue(sess({ uncachedInputTokens: 6000, cacheReadTokens: 1000, outputTokens: 4000 }), { dayKey: '2026-12-07', costOf: costOfStub });
  assert.equal(third.changed, false, '重复上报不加钱');
  const reset = led.accrue(sess({ uncachedInputTokens: 0, cacheReadTokens: 0, outputTokens: 0 }), { dayKey: '2026-12-07', costOf: costOfStub });
  assert.equal(reset.sessionCost.get('s1'), 0.016, '累计变小按 0 不记负');
  assert.equal(led.save(), true);
  const led2 = new Ledger(dir);
  led2.load();
  assert.equal(led2.state.sessions.s1.cost, 0.016);
  assert.equal(led2.todayByVendor('2026-12-07').get('deepseek'), 0.016);
  const day2 = led2.accrue(sess({ uncachedInputTokens: 6000, cacheReadTokens: 1000, outputTokens: 5000 }), { dayKey: '2026-12-08', costOf: costOfStub });
  assert.equal(day2.today.get('deepseek').cost, 0.008, '跨日另起桶');
});

// ═══════════════════════ pricefetch ═══════════════════════
check('parseDeepSeekPricing 啃页', () => {
  const r = parseDeepSeekPricing(DS_HTML);
  assert.ok(Array.isArray(r.rows), 'rows');
  assert.equal(r.rows.length, 2);
  assert.deepEqual(r.rows[0].models, ['deepseek-flash', 'flash']);
  assert.deepEqual(r.rows[0].peak, { input: 2, cache: 0.04, output: 8 });
  assert.deepEqual(r.rows[0].idle, { input: 1, cache: 0.02, output: 4 });
  assert.deepEqual(r.rows[1].peak, { input: 9, cache: 0.3, output: 27 });
  assert.deepEqual(r.rows[1].idle, { input: 4.5, cache: 0.15, output: 13.5 });
});
check('parseDeepSeekPricing 形状不对就 shape', () => {
  assert.equal(parseDeepSeekPricing('<html>模型 deepseek-flash BASE</html>').error, 'shape');
  assert.equal(parseDeepSeekPricing('').error, 'shape');
});
await acheck('fetchOpenRouterPrices 时段价取最高最低', async () => {
  const r = await fetchOpenRouterPrices(makeFetch());
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].currency, 'USD');
  assert.equal(r.rows[0].peak.input, 3);
  assert.equal(r.rows[0].peak.output, 12);
  assert.equal(r.rows[0].peak.cache, 0.06);
  assert.equal(r.rows[0].idle.input, 2);
  assert.equal(r.rows[0].idle.output, 8);
});
await acheck('fetchOpenRouterPrices 空列表', async () => {
  const r = await fetchOpenRouterPrices(makeFetch({ 'openrouter.ai/api/v1/models': () => ({ json: { data: [] } }) }));
  assert.equal(r.error, 'empty');
});
await acheck('refreshPriceCache 失败沿用旧价', async () => {
  let cache = { vendors: {} };
  cache = await refreshPriceCache(cache, '2026-12-07', makeFetch());
  assert.ok(cache.vendors.deepseek.rows, 'deepseek 抓到');
  assert.ok(cache.vendors.openrouter.rows, 'openrouter 抓到');
  const at = cache.vendors.deepseek.at;
  cache = await refreshPriceCache(cache, '2026-12-08', makeFetch({
    'api-docs.deepseek.com': () => ({ text: '<html>坏页</html>' }),
  }));
  assert.deepEqual(cache.vendors.deepseek.rows[0].peak, { input: 2, cache: 0.04, output: 8 }, '旧 rows 保住');
  assert.equal(cache.vendors.deepseek.at, at, 'at 不动');
  assert.equal(cache.vendors.deepseek.lastError, 'shape');
  assert.ok(cache.vendors.deepseek.lastTry >= at, 'lastTry 记了本次尝试');
  assert.equal(cache.date, '2026-12-07', '有一家失败就不盖章，下次读数再试');
  assert.equal(priceFetchDue(cache, '2026-12-08'), true);
});
check('priceFetchDue 按北京日', () => {
  assert.equal(priceFetchDue({ date: '2026-12-06' }, '2026-12-07'), true);
  assert.equal(priceFetchDue({ date: '2026-12-07' }, '2026-12-07'), false);
  assert.equal(priceFetchDue({}, '2026-12-07'), true);
});
check('priceRowsOf 形状', () => {
  const cache = { vendors: { deepseek: { rows: [{ label: 'x' }], from: 'f', at: 1, lastError: 'e', lastTry: 2 } } };
  const out = priceRowsOf(cache, 'deepseek');
  assert.equal(out.rows.length, 1);
  assert.deepEqual(out.source, { from: 'f', at: 1, lastError: 'e', lastTry: 2 });
  assert.deepEqual(priceRowsOf(cache, 'zai'), { rows: null, source: null });
});
await acheck('price cache 落盘往返', async () => {
  const file = priceCacheFile(path.join(TMP, 'prices'));
  const cache = { vendors: { deepseek: { rows: [{ label: 'x' }], from: 'f', at: 3 } } };
  savePriceCache(file, cache);
  const back = loadPriceCache(file);
  assert.deepEqual(back, cache);
  assert.deepEqual(loadPriceCache(path.join(TMP, 'nope')), { vendors: {} });
});

// ═══════════════════════ vendors ═══════════════════════
check('vendorOf / matchVendor', () => {
  assert.equal(vendorOf('deepseek').id, 'deepseek');
  assert.equal(vendorOf('nope'), null);
  assert.equal(matchVendor('deepseek-official').id, 'deepseek');
  assert.equal(matchVendor('kimi').id, 'moonshot');
  assert.equal(matchVendor('zhipu').id, 'zai');
  assert.equal(matchVendor('bigmodel').id, 'zai');
  assert.equal(matchVendor('my-local'), null);
  assert.equal(VENDORS.length, 4);
});
check('isLocalEndpoint', () => {
  assert.equal(isLocalEndpoint('http://127.0.0.1:8080/v1'), true);
  assert.equal(isLocalEndpoint('http://192.168.1.5/v1'), true);
  assert.equal(isLocalEndpoint('http://[::1]:9/v1'), true);
  assert.equal(isLocalEndpoint(''), false);
  assert.equal(isLocalEndpoint('https://api.deepseek.com'), false);
});
await acheck('readAccount deepseek', async () => {
  const ok = await readAccount(vendorOf('deepseek'), 'sk-x', makeFetch());
  assert.equal(ok.ok, true);
  assert.equal(ok.total, 2.71);
  assert.equal(ok.cash, 2.71);
  assert.equal(ok.granted, 0);
  assert.equal(ok.currency, 'CNY');
  const unavail = await readAccount(vendorOf('deepseek'), 'sk-x', makeFetch({ 'api.deepseek.com': () => ({ json: { is_available: false, balance_infos: [{ total_balance: '1' }] } }) }));
  assert.equal(unavail.ok, false);
  assert.equal(unavail.error, 'unavailable');
  const shape = await readAccount(vendorOf('deepseek'), 'sk-x', makeFetch({ 'api.deepseek.com': () => ({ json: {} }) }));
  assert.equal(shape.error, 'shape');
});
await acheck('readAccount openrouter 回落 credits', async () => {
  const r = await readAccount(vendorOf('openrouter'), 'sk-or', makeFetch());
  assert.equal(r.ok, true);
  assert.equal(r.total, 6);
  assert.equal(r.currency, 'USD');
  assert.equal(r.spent, 4);
});
await acheck('readAccount 无 vendor / 无 key', async () => {
  assert.equal((await readAccount(null, 'k')).error, 'unsupported');
  assert.equal((await readAccount(vendorOf('deepseek'), '')).error, 'no-key');
});
check('errorText 中英与兜底', () => {
  assert.equal(errorText('no-key', 'zh'), '没有配 API Key');
  assert.equal(errorText('no-key', 'en'), 'No API key configured');
  assert.ok(errorText('weird', 'zh').includes('weird'));
});

// ═══════════════════════ account ═══════════════════════
check('dayStartSec 北京零点', () => {
  assert.equal(dayStartSec(NOW), ms('2026-12-07T00:00:00+08:00') / 1000);
  assert.equal(dayStartSec(ms('2026-12-07T07:59:59+08:00')), ms('2026-12-07T00:00:00+08:00') / 1000);
});
check('pickDshSeries key_type 优先、名字兜底', () => {
  const dsh = { api_key: { key_type: 'DSH', name: 'x' } };
  const normal = { api_key: { key_type: 'NORMAL', name: 'DSH接入' } };
  assert.equal(pickDshSeries([normal, dsh]), dsh);
  assert.equal(pickDshSeries([normal]), null);
  assert.equal(pickDshSeries([{ api_key: { key_type: 'OTHER', name: 'DeepSeek Harness' } }]).api_key.name, 'DeepSeek Harness');
  assert.equal(pickDshSeries(null), null);
});
check('sumBuckets 窗口与求和', () => {
  const buckets = [
    { time: DS - 86400, usage: { REQUEST: 5, PROMPT_CACHE_MISS_TOKEN: 100, PROMPT_CACHE_HIT_TOKEN: 1000, RESPONSE_TOKEN: 200 } },
    { time: DS, usage: { REQUEST: 18, PROMPT_CACHE_MISS_TOKEN: 295615, PROMPT_CACHE_HIT_TOKEN: 31646, RESPONSE_TOKEN: 82451 } },
    { time: DS + 86400, usage: { REQUEST: 999, PROMPT_CACHE_MISS_TOKEN: 999, PROMPT_CACHE_HIT_TOKEN: 999, RESPONSE_TOKEN: 999 } },
  ];
  const today = sumBuckets(buckets, DS, DS + 86400, false);
  assert.equal(today.requests, 18);
  assert.deepEqual(today.tokens, { uncachedInputTokens: 295615, cacheReadTokens: 31646, outputTokens: 82451 });
  const d30 = sumBuckets(buckets, DS - 29 * 86400, DS + 86400, true);
  assert.equal(d30.requests, 23);
  const withCost = sumBuckets([{ time: DS, cost: '1.25' }, { time: DS, cost: 'bogus' }], DS, DS + 86400, true);
  assert.equal(withCost.cost, 1.25);
});
check('envelopeData 信封', () => {
  assert.deepEqual(envelopeData({ code: 0, data: { biz_code: 0, biz_data: { a: 1 } } }), { a: 1 });
  assert.deepEqual(envelopeData({ code: 40003 }), { __expired: true });
  assert.equal(envelopeData({ code: 0, data: { biz_code: 40002 } }), null);
  assert.equal(envelopeData(null), null);
  assert.equal(envelopeData({ code: 0, data: { biz_code: 0 } }), null, 'biz_data 缺失算 null 不对？—— 缺失即空');
});
await acheck('platformGet 分类', async () => {
  const ok = await platformGet('https://platform.deepseek.com', '/x', 'tok', makeFetch({ 'platform.deepseek.com/x': () => ({ json: { code: 0, data: { biz_code: 0, biz_data: { v: 1 } } } }) }), 8000);
  assert.deepEqual(ok, { data: { v: 1 } });
  const expired = await platformGet('https://platform.deepseek.com', '/x', 'tok', makeFetch({ 'platform.deepseek.com/x': () => ({ json: { code: 40003, data: {} } }) }), 8000);
  assert.equal(expired.expired, true);
  const shape = await platformGet('https://platform.deepseek.com', '/x', 'tok', makeFetch({ 'platform.deepseek.com/x': () => ({ text: '<html>坏</html>' }) }), 8000);
  assert.equal(shape.error, 'shape');
  const big = await platformGet('https://platform.deepseek.com', '/x', 'tok', makeFetch({ 'platform.deepseek.com/x': () => ({ json: { pad: 'a'.repeat(70000) } }) }), 8000);
  assert.equal(big.error, 'shape', '超 64KB');
  const down = await platformGet('https://platform.deepseek.com', '/x', 'tok', async () => { throw new Error('eol'); }, 8000);
  assert.equal(down.error, 'no-response');
});
await acheck('readAccountToken', async () => {
  const ctx = { credentials: { readRecord: async () => ({ kind: 'grant', payload: { version: 1, token: 'tok64', issuer: 'x' } }) } };
  assert.equal(await readAccountToken(ctx), 'tok64');
  const noGrant = { credentials: { readRecord: async () => ({ kind: 'api-key', payload: { key: 'x' } }) } };
  assert.equal(await readAccountToken(noGrant), null);
  assert.equal(await readAccountToken({ credentials: {} }), null);
  assert.equal(await readAccountToken({}), null);
});
await acheck('accountState 全链路（DSH Key 过滤）', async () => {
  resetAccountCache();
  const f = makeFetch();
  const ctx = { credentials: { readRecord: async () => ({ kind: 'grant', payload: { token: 'tok64' } }) } };
  const st = await accountState(ctx, { fetchImpl: f, now: NOW, refreshSec: 120 });
  assert.equal(st.ok, true);
  assert.equal(st.contact, '183******85');
  assert.equal(st.currency, 'CNY');
  assert.equal(st.topped, 2.71308946);
  assert.equal(st.bonus, 0);
  assert.equal(st.available, 2.71308946);
  assert.equal(st.totalCost, 178.29839494);
  assert.equal(st.usage.today.cost, 1.25, '今日钱来自 DSH 系列');
  assert.equal(st.usage.today.requests, 18, 'NORMAL 系列的 500 没混进来');
  assert.equal(st.usage.d30.cost, 1.65);
  assert.equal(st.usage.d30.requests, 23);
  assert.equal(st.usage.d30.tokens.outputTokens, 82651);
});
await acheck('accountState 没登录 / 过期', async () => {
  resetAccountCache();
  const noLogin = await accountState({ credentials: { readRecord: async () => undefined } }, { fetchImpl: makeFetch(), now: NOW });
  assert.equal(noLogin.ok, false);
  assert.equal(noLogin.reason, 'no-login');
  resetAccountCache();
  const expired = await accountState(
    { credentials: { readRecord: async () => ({ kind: 'grant', payload: { token: 't' } }) } },
    { fetchImpl: makeFetch({ 'get_user_summary': () => ({ json: { code: 40003, data: {} } }) }), now: NOW },
  );
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, 'expired');
});
await acheck('accountState 缓存 TTL 与 force', async () => {
  resetAccountCache();
  const f = makeFetch();
  const ctx = { credentials: { readRecord: async () => ({ kind: 'grant', payload: { token: 't' } }) } };
  await accountState(ctx, { fetchImpl: f, now: NOW });
  const afterFirst = f.state.calls;
  await accountState(ctx, { fetchImpl: f, now: NOW + 1000 });
  assert.equal(f.state.calls, afterFirst, 'TTL 内不再发请求');
  await accountState(ctx, { fetchImpl: f, now: NOW + 1000, force: true });
  assert.ok(f.state.calls > afterFirst, 'force 绕开缓存');
});
await acheck('accountState 没有 DSH 系列则用量块不摆', async () => {
  resetAccountCache();
  const amountNoDsh = JSON.parse(JSON.stringify(AMOUNT));
  amountNoDsh.data.biz_data.series = amountNoDsh.data.biz_data.series.filter((s) => s.api_key.key_type !== 'DSH');
  const st = await accountState(
    { credentials: { readRecord: async () => ({ kind: 'grant', payload: { token: 't' } }) } },
    { fetchImpl: makeFetch({ 'usage/by_api_key/amount': () => ({ json: amountNoDsh }) }), now: NOW },
  );
  assert.equal(st.ok, true, '余额照摆');
  assert.equal(st.usage, null);
});

// ═══════════════════════ 宿主路由集成 ═══════════════════════
function fakeRes() {
  return { code: 0, headers: null, body: '', writeHead(code, headers) { this.code = code; this.headers = headers; }, end(text) { this.body = text; } };
}
function fakeReq(method, url, extra = {}) {
  return { method, url, headers: { origin: 'http://127.0.0.1:6673', host: '127.0.0.1:6673', ...extra.headers }, socket: { remoteAddress: '127.0.0.1' }, [Symbol.asyncIterator]: extra.body ? async function* () { yield Buffer.from(extra.body); } : undefined };
}
function fakeCtx(readRecord, providers) {
  const routes = [];
  const ctx = {
    webServer: { host: '127.0.0.1', register(spec) { routes.push(spec); } },
    credentials: { readRecord, resolve: async (ref) => (ref === 'DEEPSEEK_API_KEY' ? { value: 'sk-test' } : undefined) },
    get: (k) => (k === 'llm' ? { listConfigurableProviders: () => providers } : null),
    logger: { warn() {}, info() {} },
    effect(fn) { fn(); },
  };
  return { ctx, routes };
}

const realFetch = globalThis.fetch;
await acheck('路由集成：账号路线', async () => {
  resetAccountCache();
  globalThis.fetch = makeFetch();
  // 每个路由用例自己的数据目录：settings.json 会互相漏（holidays 会把峰时判成闲时）。
  process.env.DSH_HOME = fs.mkdtempSync(path.join(TMP, 'acct-'));
  try {
    const { ctx, routes } = fakeCtx(
      async () => ({ kind: 'grant', payload: { token: 'tok64' } }),
      [{ id: 'deepseek-official', displayName: 'DeepSeek', model: 'deepseek-flash', models: ['deepseek-flash'] }],
    );
    const mod = await import(`./lib/index.js?t=acct`);
    mod.apply(ctx, {});
    assert.equal(routes.length, 4, '四条路由');
    const get = routes.find((r) => r.path === '/api/dsh-api-costbar');
    const res = fakeRes();
    await get.handler(fakeReq('GET', '/api/dsh-api-costbar?debug=1'), res);
    assert.equal(res.code, 200);
    const body = JSON.parse(res.body);
    assert.equal(body.ok, true);
    assert.equal(body.route, 'account');
    assert.equal(body.account.contact, '183******85');
    assert.equal(body.account.usage.d30.requests, 23);
    const ds = body.vendors.find((v) => v.id === 'deepseek');
    assert.equal(ds.route, 'account');
    assert.equal(ds.supported, true);
    assert.equal(ds.total, 2.71308946);
    assert.equal(ds.today.cost, 1.25, '今日以 Platform 账目为准');
    assert.equal(ds.today.requests, 18);
    assert.ok(body.debug.trace, 'debug 轨迹在');
    // 设置路由：下限钳制 + 节假日 + 开关
    const set = routes.find((r) => r.path === '/api/dsh-api-costbar/settings');
    const res2 = fakeRes();
    await set.handler(fakeReq('POST', '/api/dsh-api-costbar/settings', { body: JSON.stringify({ refreshSec: 5, holidays: ['2026-12-07'], autoRefresh: false }) }), res2);
    const s2 = JSON.parse(res2.body);
    assert.equal(s2.settings.refreshSec, 15, '下限 15');
    assert.deepEqual(s2.settings.holidays, ['2026-12-07']);
    assert.equal(s2.settings.autoRefresh, false);
    // 单价路由：桩全通
    const pr = routes.find((r) => r.path === '/api/dsh-api-costbar/prices');
    const res3 = fakeRes();
    await pr.handler(fakeReq('POST', '/api/dsh-api-costbar/prices'), res3);
    const p3 = JSON.parse(res3.body);
    assert.equal(p3.ok, true);
    assert.equal(p3.vendors.deepseek.ok, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});
await acheck('路由集成：回落 API Key 路线 + 上报记账', async () => {
  resetAccountCache();
  globalThis.fetch = makeFetch();
  process.env.DSH_HOME = fs.mkdtempSync(path.join(TMP, 'key-'));
  try {
    const { ctx, routes } = fakeCtx(
      async () => undefined,
      [{ id: 'deepseek-official', displayName: 'DeepSeek', model: 'deepseek-flash', models: ['deepseek-flash'] }],
    );
    const mod = await import(`./lib/index.js?t=key`);
    mod.apply(ctx, {});
    const get = routes.find((r) => r.path === '/api/dsh-api-costbar');
    const res = fakeRes();
    await get.handler(fakeReq('GET', '/api/dsh-api-costbar'), res);
    const body = JSON.parse(res.body);
    assert.equal(body.route, 'key');
    assert.equal(body.account.reason, 'no-login');
    const ds = body.vendors.find((v) => v.id === 'deepseek');
    assert.equal(ds.supported, true, '约定引用 DEEPSEEK_API_KEY 解析得到 Key');
    assert.equal(ds.keyRef, 'DEEPSEEK_API_KEY');
    assert.equal(ds.total, 2.71);
    // 上报：首见基线 → 再报做差
    const sessions = [{ id: 's1', vendor: 'deepseek', model: 'deepseek-flash', tokens: { uncachedInputTokens: 1e6, cacheReadTokens: 1e6, outputTokens: 1e6 } }];
    const body1 = JSON.stringify({ sessions, focused: 's1' });
    const r1 = fakeRes();
    await get.handler(fakeReq('POST', '/api/dsh-api-costbar', { body: body1 }), r1);
    const j1 = JSON.parse(r1.body);
    assert.equal(j1.focused.cost, 0, '首见只建基线');
    const sessions2 = [{ id: 's1', vendor: 'deepseek', model: 'deepseek-flash', tokens: { uncachedInputTokens: 2e6, cacheReadTokens: 1e6, outputTokens: 2e6 } }];
    const r2 = fakeRes();
    await get.handler(fakeReq('POST', '/api/dsh-api-costbar', { body: JSON.stringify({ sessions: sessions2, focused: 's1' }) }), r2);
    const j2 = JSON.parse(r2.body);
    // 期望值取响应自己带的 peakNow：跨 9/12/14/18 点边界跑测试也不会一边峰一边闲。
    const expect = costOf('deepseek', 'deepseek-flash', { uncachedInputTokens: 1e6, cacheReadTokens: 0, outputTokens: 1e6 }, j2.peakNow);
    assert.ok(Math.abs(j2.focused.cost - expect) < 1e-9, `本会话花费 ${j2.focused.cost} ≈ ${expect}`);
    assert.ok(j2.vendors.find((v) => v.id === 'deepseek').today.cost > 0, '今日有账');
    // 跨源挡掉
    const r3 = fakeRes();
    await get.handler(fakeReq('GET', '/api/dsh-api-costbar', { headers: { origin: 'http://evil.example', host: '127.0.0.1:6673' } }), r3);
    assert.equal(r3.code, 403);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---- 汇总 ----
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`#passes=${passes}`);
console.log(`#fails=${fails}`);
process.exitCode = fails === 0 ? 0 : 1;