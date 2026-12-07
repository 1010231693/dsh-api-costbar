/**
 * dsh-api-costbar — 账号路线取数（DeepSeek 平台）。
 *
 * 用户在 DSH 设置里登录过 DeepSeek 账号时，宿主把一枚 grant token 存进凭据服务
 * （键 `deepseek-account-platform/default`）。这枚 token 能直接调平台接口：
 *   · /api/v0/users/get_user_summary        充值/赠金钱包 + 累计消费 total_costs
 *   · /api/v0/usage/by_api_key/amount       按 Key×模型×天的请求数与四类 token
 *   · /api/v0/usage/by_api_key/cost         同形状的每日金额（CNY 字符串）
 *   · /auth-api/v0/users/current            资料（脱敏手机/邮箱）
 * 信封统一 {code:0,data:{biz_code:0,biz_data}}；401 或 40003 = token 过期 → 回落 API Key 路线。
 *
 * 「今日 / 近30天」只认 **DSH 自己那把 Key**：平台给每把 Key 分系列，应用托管 Key 的
 * key_type 是 "DSH"（名字 DeepSeek Harness、sensitive_id 为空）；用户自建的普通 Key 是
 * "NORMAL"，别的工具花的是它们的钱，不能混进来。找不到 DSH 系列时用量块不摆，余额照摆。
 *
 * 日桶边界按北京时区（UTC+8）切，与峰谷口径一致。成功结果带 TTL 缓存（刷新间隔同档），
 * debug 请求绕开缓存看真实过程。
 */

const ACCOUNT_KEY = 'deepseek-account-platform/default';
const DSH_KEY_TYPE = 'DSH';
const DSH_KEY_NAME = 'DeepSeek Harness';
const DEFAULT_ORIGIN = 'https://platform.deepseek.com';
const BODY_LIMIT = 65536;

/** 北京时区（UTC+8）某一天的零点 epoch 秒。 */
function dayStartSec(nowMs, offsetHours = 8) {
  const shifted = Math.floor((nowMs / 1000 + offsetHours * 3600) / 86400) * 86400;
  return shifted - offsetHours * 3600;
}

/** 从平台的 series 里挑出 DSH 自己那把 Key：key_type 优先，名字兜底。 */
function pickDshSeries(series) {
  const list = Array.isArray(series) ? series : [];
  return list.find((s) => s && s.api_key && s.api_key.key_type === DSH_KEY_TYPE)
    || list.find((s) => s && s.api_key && s.api_key.name === DSH_KEY_NAME)
    || null;
}

/**
 * 把日桶加总成一段用量。token 字段映射到台账同名三字段：
 * PROMPT_CACHE_MISS_TOKEN→uncachedInputTokens、PROMPT_CACHE_HIT_TOKEN→cacheReadTokens、
 * RESPONSE_TOKEN→outputTokens。
 */
function sumBuckets(buckets, fromSec, toSec, withCost) {
  const out = {
    cost: 0,
    requests: 0,
    tokens: { uncachedInputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
    days: 0,
  };
  for (const b of Array.isArray(buckets) ? buckets : []) {
    const time = Number(b && b.time);
    if (!Number.isFinite(time) || time < fromSec || time >= toSec) continue;
    const usage = (b && b.usage) || {};
    out.requests += Number(usage.REQUEST) || 0;
    out.tokens.uncachedInputTokens += Number(usage.PROMPT_CACHE_MISS_TOKEN) || 0;
    out.tokens.cacheReadTokens += Number(usage.PROMPT_CACHE_HIT_TOKEN) || 0;
    out.tokens.outputTokens += Number(usage.RESPONSE_TOKEN) || 0;
    if (withCost) {
      const cost = Number(b && b.cost);
      if (Number.isFinite(cost)) out.cost += cost;
    }
    out.days += 1;
  }
  return out;
}

/** 拆平台信封：{code:0,data:{biz_code:0,biz_data}}；拆不开返回 null。 */
function envelopeData(payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (payload.code === 40003) return { __expired: true };
  const data = payload.data;
  if (!data || typeof data !== 'object') return null;
  if (data.biz_code !== 0) return null;
  return data.biz_data ?? null;
}

/**
 * 一次平台 GET：带 x-dsh-auth-token，读有界响应体，拆信封。
 * 失败分类：expired（401/40003）/ no-response（网络或取消）/ shape（拆不开）。
 */
async function platformGet(origin, path, token, fetchImpl, timeoutMs) {
  let response;
  try {
    response = await fetchImpl(`${origin}${path}`, {
      method: 'GET',
      headers: { 'x-dsh-auth-token': token },
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { error: 'no-response' };
  }
  if (response.status === 401) return { expired: true };
  if (!response.ok || response.body == null) return { error: 'network' };
  let text;
  try {
    text = await response.text();
  } catch {
    return { error: 'no-response' };
  }
  if (text.length > BODY_LIMIT) return { error: 'shape' };
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return { error: 'shape' };
  }
  if (response.status === 401) return { expired: true };
  const data = envelopeData(payload);
  if (data && data.__expired) return { expired: true };
  if (data === null) return { error: 'shape' };
  return { data };
}

/** 凭据服务里的账号 grant token；读不到返回 null。 */
async function readAccountToken(ctx) {
  const creds = ctx && (ctx.credentials || (typeof ctx.get === 'function' ? ctx.get('credentials') : null));
  if (!creds || typeof creds.readRecord !== 'function') return null;
  try {
    const record = await creds.readRecord(ACCOUNT_KEY);
    if (!record || record.kind !== 'grant') return null;
    const payload = record.payload;
    const token = payload && typeof payload.token === 'string' ? payload.token.trim() : '';
    return token || null;
  } catch {
    return null;
  }
}

/** 一次账号路线读取的缓存（TTL 同刷新间隔档）；debug 绕开。 */
let acctCache = { at: 0, value: null };

/**
 * 账号路线总入口：有 token 且接口读得通 → ok 块；否则给回落原因。
 * @param opts.fetchImpl 注入 fetch（测试用）；@param opts.force 绕开缓存；@param opts.trace 调试轨迹。
 */
async function accountState(ctx, opts = {}) {
  const refreshMs = Math.max(15, Number(opts.refreshSec) || 120) * 1000;
  const now = opts.now || Date.now();
  if (!opts.force && acctCache.value && now - acctCache.at < refreshMs) return acctCache.value;

  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const origin = String(opts.origin || DEFAULT_ORIGIN).replace(/\/+$/, '');
  const trace = opts.trace;
  const note = (entry) => { if (trace) trace.push({ account: entry }); };

  const token = await readAccountToken(ctx);
  if (!token) {
    const value = { ok: false, reason: 'no-login', at: now };
    acctCache = { at: now, value };
    return value;
  }

  const dayStart = dayStartSec(now);
  const start = dayStart - 29 * 86400;
  const end = dayStart + 86400;
  const [summary, profile, amount, cost] = await Promise.all([
    platformGet(origin, '/api/v0/users/get_user_summary', token, fetchImpl, 8000),
    platformGet(origin, '/auth-api/v0/users/current', token, fetchImpl, 8000),
    platformGet(origin, `/api/v0/usage/by_api_key/amount?start=${start}&end=${end}`, token, fetchImpl, 8000),
    platformGet(origin, `/api/v0/usage/by_api_key/cost?start=${start}&end=${end}`, token, fetchImpl, 8000),
  ]);

  const expired = [summary, profile, amount, cost].some((r) => r.expired);
  if (expired) {
    const value = { ok: false, reason: 'expired', at: now };
    acctCache = { at: now, value };
    note({ step: 'expired' });
    return value;
  }

  // 余额与累计消费来自 summary；资料读不到不算失败（只是少一个脱敏联系方式）。
  let available = null;
  let topped = null;
  let bonus = 0;
  let currency = 'CNY';
  let totalCost = null;
  if (summary.data) {
    const normal = Array.isArray(summary.data.normal_wallets) ? summary.data.normal_wallets : [];
    const granted = Array.isArray(summary.data.bonus_wallets) ? summary.data.bonus_wallets : [];
    const first = normal[0] || {};
    topped = first.balance != null ? Number(first.balance) : null;
    if (first.currency) currency = String(first.currency);
    bonus = granted.reduce((sum, w) => sum + (Number(w && w.balance) || 0), 0);
    available = topped == null ? null : topped + bonus;
    const costs = Array.isArray(summary.data.total_costs) ? summary.data.total_costs : [];
    totalCost = costs[0] && costs[0].amount != null ? Number(costs[0].amount) : null;
  }

  // 用量：amount 端点给 token 与请求数（DSH 系列），cost 端点给钱（DSH 系列）。
  let usage = null;
  if (amount.data && cost.data) {
    const series = pickDshSeries(amount.data.series);
    // cost 端点的 biz_data 外面多包一层币种组：data:[{currency, series:[…]}]。
    const costGroups = Array.isArray(cost.data.data) ? cost.data.data : [];
    const costSeries = pickDshSeries(costGroups.flatMap((g) => (g && g.series) || []));
    if (series) {
      const amountBuckets = Array.isArray(series.buckets) ? series.buckets : [];
      const costBuckets = costSeries && Array.isArray(costSeries.buckets) ? costSeries.buckets : [];
      const costOf = (from, to) => sumBuckets(costBuckets, from, to, true).cost;
      const today = sumBuckets(amountBuckets, dayStart, dayStart + 86400, false);
      const d30 = sumBuckets(amountBuckets, start, end, false);
      today.cost = costOf(dayStart, dayStart + 86400);
      d30.cost = costOf(start, end);
      usage = { today, d30 };
    }
  }

  const value = summary.data || usage
    ? {
      ok: true,
      at: now,
      origin,
      contact: profile.data ? (profile.data.mobile_number || profile.data.mobile || profile.data.email || null) : null,
      currency,
      topped,
      bonus,
      available,
      totalCost,
      usage,
      source: origin.replace(/^https?:\/\//, ''),
    }
    : { ok: false, reason: summary.error || amount.error || cost.error || 'shape', at: now };
  acctCache = { at: now, value };
  note({ step: 'ok', hasUsage: !!usage });
  return value;
}

/** 测试用：清掉进程内的账号缓存。 */
function resetAccountCache() { acctCache = { at: 0, value: null }; }

export {
  ACCOUNT_KEY,
  DSH_KEY_TYPE,
  DSH_KEY_NAME,
  DEFAULT_ORIGIN,
  dayStartSec,
  pickDshSeries,
  sumBuckets,
  envelopeData,
  platformGet,
  readAccountToken,
  accountState,
  resetAccountCache,
};