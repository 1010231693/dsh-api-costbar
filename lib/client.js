/**
 * dsh-api-costbar — 浏览器半。
 *
 * 三个注册点：
 *   · sidebar.footer.action：侧栏底部那一格（读数条 + 两个可点区）。
 *   · conversation.composer.dock：会话作用域的隐形「信标」，把当前聚焦会话的
 *     provider / 模型 / 累计 token 广播给那一格（footer 是 root 作用域，自己拿不到
 *     sessionId，只能靠这个信标）。
 *   · settings.section：设置页里的一节（默认厂商 / Key 引用 / 刷新间隔）。
 *
 * 数据来自宿主 GET|POST /api/dsh-api-costbar：余额、单价、峰谷与记账都在宿主算，
 * 客户端只负责显示与把会话快照里的累计 token 交出去。切换厂商只是切换「看哪家」，
 * 不动 DSH 的当前模型。样式只用 --dsw-* 变量（带兜底色），跟随明暗主题。
 */
window.__ModuleLoader__.load({
  id: 'dsh-api-costbar',
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require('react');
    const { useState, useEffect, useRef, useCallback, useMemo } = React;
    const h = React.createElement;

    const NS = 'dsh-api-costbar';
    const ROUTE = '/api/dsh-api-costbar';
    const POLL_MS = 30 * 1000;
    const FAST_RETRY = [3000, 8000, 15000, 30000];

    // ---- 焦点会话信标：dock 里的隐形组件写，footer 那一格读 ----
    const beacon = { mounted: false, id: '', title: '', vendor: '', model: '', tokens: null };
    const beaconListeners = new Set();
    /** 自动刷新开关：明细面板顶部那个按钮控制它，两个循环（上报会话、拉读数）都先看它的脸色。
     *  关着时只有手动那两条路还取数：点「刷新单价」、以及打开设置页那一次。 */
    let autoRefresh = true;
    function setAutoRefresh(on) { autoRefresh = !!on; }
    function autoRefreshOn() { return autoRefresh; }

    function publishBeacon(patch) {
      let changed = false;
      for (const [key, value] of Object.entries(patch)) {
        if (key === 'tokens') {
          const a = beacon.tokens || {}, b = value || {};
          if (a.uncachedInputTokens !== b.uncachedInputTokens || a.cacheReadTokens !== b.cacheReadTokens || a.outputTokens !== b.outputTokens) changed = true;
          continue;
        }
        if (beacon[key] !== value) changed = true;
        beacon[key] = value;
      }
      if (changed) for (const fn of beaconListeners) fn();
    }

    // ---- 数字与文案 ----
    const ZH = {
      label: 'API 费用',
      none: '没有可显示用量的账户',
      noKey: '没配 Key',
      loadFail: '读不到宿主数据',
      refresh: '刷新',
      viewing: '正在显示',
      def: '默认',
      setDef: '设为默认',
      models: '可显示用量的账户与模型',
      offTitle: '读不到余额的接入（不列出）',
      today: '今日',
      d30: '近30天',
      req: '请求',
      session: '会话',
      model: '模型',
      sessionSelf: '本会话（自记）',
      bal: '余',
      cash: '充值余额',
      granted: '赠金',
      available: '可用余额',
      spent: '累计消费',
      perMillion: '单价 = 每百万 token：输入 / 缓存命中 / 输出',
      perMillionShort: '单价/百万 token',
      peak: '峰时',
      idle: '闲时',
      fallback: '本会话的用量记在 {v} 名下，不按这一家计费；这一格显示的是默认厂商',
      defHere: '这一格显示的是默认厂商；点这一格可以改看别家的余额',
      localSession: '本会话是本地模型，不计费',
      close: '再点一次或点别处关闭',
      srcAccount: '账号路线 · 余额与账目来自 Platform 接口',
      srcKey: '余额来自各家官方接口 · 花费按单价换算（自记台账）',
      updated: '更新于',
      tokens: 'token',
      unknown: '未知',
      badgeAccount: '账号 · 已登录',
      badgeKey: 'API Key 路线',
      interval: '间隔',
      seconds: '秒',
      holidays: '节假日',
      holTip: '覆盖内置放假表（到 2026 年）：逗号分隔的 YYYY-MM-DD，留空 = 用内置表。这张表决定峰时 / 闲时档位',
      holPh: 'YYYY-MM-DD，逗号分隔',
      ctrHint: '默认厂商在账户与模型列表里设',
      auto: '自动刷新',
      autoOff: '已停',
      autoOnTip: '点一下停掉自动取数：余额、单价、今日都不再自己更新（「刷新单价」随时还能点）',
      autoOffTip: '点一下恢复自动取数，间隔也随之生效',
      refreshPrices: '刷新单价',
      pricesOk: '单价已刷新',
      pricesPart: '有几家没刷到',
      pricesFail: '单价没刷到，还在用上次查到的',
      priceErr: { timeout: '超时', network: '连不上', shape: '读不懂页面', empty: '没数据', unknown: '没原因' },
      priceSrc: '单价抓自',
      priceBuiltin: '还在用内置单价（自动抓取没成功）',
      priceFailed: '这次没抓到，沿用上次抓到的',
      note: '切换厂商只改这里显示谁，不改 DSH 当前模型。',
    };
    const EN = {
      label: 'API cost', none: 'No account with readable usage', noKey: 'No key',
      loadFail: 'Host data unavailable', refresh: 'Refresh', viewing: 'Showing', def: 'Default', setDef: 'Set default',
      models: 'Accounts and models with readable usage', offTitle: 'Connections without a balance API',
      today: 'Today', d30: '30 days', req: 'req', session: 'Session', model: 'Model', sessionSelf: 'This session (ledger)',
      bal: 'Bal', cash: 'Topped up', granted: 'Granted', available: 'Available', spent: 'All-time spend',
      perMillion: 'Price per million tokens: input / cache hit / output', perMillionShort: 'Price / M tokens',
      peak: 'Peak', idle: 'Off-peak',
      fallback: 'This session bills to {v}, not this vendor; this cell shows the default vendor',
      defHere: 'Showing the default vendor; click this cell to view another balance',
      localSession: 'Local model: nothing billed', close: 'Click again or click outside to close',
      srcAccount: 'Account route · balances and usage from the Platform API',
      srcKey: 'Balances from each vendor API; cost computed from fetched prices (local ledger)',
      updated: 'Updated', tokens: 'tokens', unknown: 'unknown',
      badgeAccount: 'Account · signed in', badgeKey: 'API key route',
      interval: 'Interval', seconds: 's', holidays: 'Holidays',
      holTip: 'Overrides the built-in holiday table (through 2026): comma-separated YYYY-MM-DD; empty = built-in. It drives peak/off-peak pricing',
      holPh: 'YYYY-MM-DD, comma-separated',
      ctrHint: 'Default vendor is set in the accounts list',
      auto: 'Auto refresh', autoOff: 'paused',
      autoOnTip: 'Click to stop all automatic fetches: balances, prices and today freeze (Refresh prices still works anytime)',
      autoOffTip: 'Click to resume automatic fetches; the interval applies again',
      refreshPrices: 'Refresh prices', pricesOk: 'Prices refreshed', pricesPart: 'Some vendors failed',
      pricesFail: 'Refresh failed; still using the last fetched prices',
      priceErr: { timeout: 'timeout', network: 'no route', shape: 'unreadable page', empty: 'no data', unknown: 'no reason' },
      priceSrc: 'Prices fetched from',
      priceBuiltin: 'Still on built-in prices (the auto fetch has not succeeded)',
      priceFailed: 'This fetch failed; still using the last fetched prices',
      note: 'Switching a vendor only changes what is shown here, not the DSH model.',
    };
    function langOf(ctx) {
      // 客户端 ctx 是代理：没注入 locale 时读它会抛错，必须兜住，否则整条插件被宿主判定为加载失败。
      let code = '';
      try { code = String((ctx?.locale?.current?.() || ctx?.locale?.language) || ''); } catch { /* 未注入 locale：改用浏览器语言 */ }
      if (!code && typeof navigator !== 'undefined') code = String(navigator.language || '');
      return (code || 'zh').toLowerCase().startsWith('en') ? EN : ZH;
    }

    function money(value, currency) {
      if (value === null || value === undefined || !Number.isFinite(value)) return '—';
      const sign = currency === 'USD' ? '$' : currency === 'CNY' ? '¥' : `${currency} `;
      return sign + value.toFixed(2);
    }
    function tokensText(t) {
      if (!t) return '—';
      const fmt = (n) => {
        n = Number(n) || 0;
        return n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
      };
      return `${fmt(t.uncachedInputTokens)} 入 · ${fmt(t.cacheReadTokens)} 命中 · ${fmt(t.outputTokens)} 出`;
    }
    function fmtTok(n) {
      n = Number(n) || 0;
      return n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
    }

    function shortModel(name) {
      const text = String(name || '');
      if (text === '') return '—';
      const parts = text.split(/[-_.]/);
      const keep = [];
      for (const part of parts) {
        keep.push(part);
        if (/\d/.test(part) || keep.join('').length >= 8) break;
      }
      const joined = keep.join('-');
      return (joined.length > 14 ? `${joined.slice(0, 13)}…` : joined) || text.slice(0, 14);
    }

    const CSS = `
.pvw{position:relative;display:flex;align-items:center;gap:6px;min-height:26px;padding:2px 6px;font-size:12px;line-height:1.35;color:var(--dsw-alias-text-1,#c9d2de);width:100%}
.pvw .pvw-lamp{width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-success,#3fbf7f);flex:0 0 auto;box-shadow:0 0 0 2px rgba(63,191,127,.16)}
.pvw.amber .pvw-lamp{background:var(--dsw-alias-warning,#d9a13b);box-shadow:0 0 0 2px rgba(217,161,59,.18)}
.pvw .pvw-zone{display:flex;align-items:center;gap:4px;cursor:pointer;border-radius:5px;padding:2px 4px;white-space:nowrap;overflow:hidden}
.pvw .pvw-zone:hover{background:var(--dsw-alias-fill-2,rgba(255,255,255,.06))}
.pvw .pvw-mdl{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-text-1,#c9d2de)}
.pvw .pvw-bal{flex:0 0 auto;color:var(--dsw-alias-success,#3fbf7f);font-weight:600}
.pvw .pvw-cost{color:var(--dsw-alias-accent,#5b9cff);font-weight:600}
.pvw .pvw-chev{position:relative;width:9px;height:9px;flex:0 0 auto;display:inline-block}
.pvw .pvw-chev::after{content:"";position:absolute;left:50%;top:50%;width:5px;height:5px;border-right:1.4px solid var(--dsw-alias-text-3,#7f8899);border-bottom:1.4px solid var(--dsw-alias-text-3,#7f8899);transform:translate(-50%,-68%) rotate(45deg)}
.pvw .pvw-caret{position:relative;width:9px;height:9px;flex:0 0 auto;display:inline-block}
.pvw .pvw-caret::after{content:"";position:absolute;left:50%;top:50%;width:5px;height:5px;border-right:1.4px solid var(--dsw-alias-text-3,#7f8899);border-top:1.4px solid var(--dsw-alias-text-3,#7f8899);transform:translate(-50%,-50%) rotate(45deg)}
.pvw .pvw-lamp-off{opacity:.4;box-shadow:none}
.pvw .pvw-dim{color:var(--dsw-alias-text-3,#7f8899);font-weight:400;font-size:11px}
.pvw .pvw-narrow{display:flex;align-items:center;gap:6px}
.pvw-tip{position:fixed;z-index:1200;width:min(420px,calc(100vw - 24px));background:#12141f;border:1px solid rgba(150,160,255,.24);border-radius:9px;box-shadow:0 16px 40px rgba(0,0,0,.62);overflow:hidden;font-size:12px;color:#a9b4cf}
.pvw-tip::before{content:"";display:block;height:3px;background:linear-gradient(90deg,#ff4d6d,#ffcc4d,#4de0a0,#4aa8ff,#b06cff)}
.pvw-tip h4{margin:0;padding:8px 12px;font-size:12.5px;color:#f3f6ff;background:linear-gradient(90deg,rgba(120,130,255,.16),transparent);border-bottom:1px solid rgba(150,160,255,.2)}
.pvw-tip dl{margin:0;padding:8px 12px;display:grid;grid-template-columns:auto 1fr;gap:4px 10px}
.pvw-tip dl.b{border-left:3px solid #4de0a0;background:linear-gradient(90deg,rgba(77,224,160,.22),transparent 82%);color:#84e6b6}
.pvw-tip dl.b dt{color:#84e6b6}
.pvw-tip dl.b dd{color:#c9ffde;font-weight:600;text-shadow:0 0 12px rgba(77,224,160,.5)}
.pvw-tip dl.s{border-left:3px solid #4aa8ff;background:linear-gradient(90deg,rgba(74,168,255,.22),transparent 82%);color:#a9c8f5}
.pvw-tip dl.s dt{color:#a9c8f5}
.pvw-tip dl.s dd{color:#e4f1ff;font-weight:600;text-shadow:0 0 12px rgba(74,168,255,.5)}
.pvw-tip dl.p{border-left:3px solid #b06cff;background:linear-gradient(90deg,rgba(176,108,255,.22),transparent 84%);grid-template-columns:1fr}
.pvw-tip dl.p .pvw-row dt.pk{color:#ff7a8f}
.pvw-tip dl.p .pvw-row dt.il{color:#6fe0d0}
.pvw-tip dl.p .pvw-row dt{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pvw-tip dl.p .pvw-row dd{flex:0 0 auto;white-space:nowrap;color:#f1e8ff;text-shadow:0 0 12px rgba(176,108,255,.5)}
.pvw-tip dt{margin:0;font-weight:400}
.pvw-tip dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}
.pvw-tip dd.mut{font-weight:400;opacity:.85}
.pvw-tip .pvw-note{padding:7px 12px;font-size:11px;color:#8f9ec2;border-top:1px solid rgba(150,160,255,.18)}
.pvw-tip .pvw-rows{padding:6px 12px}
.pvw-tip .pvw-row{display:flex;align-items:center;gap:6px;padding:5px 6px;border-radius:6px}
.pvw-tip .pvw-row button{all:unset;cursor:pointer;flex:1 1 auto;display:flex;align-items:center;gap:6px;min-width:0}
.pvw-tip .pvw-row.cur{background:rgba(176,108,255,.16)}
.pvw-tag{flex:0 0 auto;font-size:10px;padding:1px 5px;border-radius:4px;background:rgba(91,156,255,.18);color:var(--dsw-alias-accent,#5b9cff)}
.pvw-tag.def{background:rgba(217,161,59,.18);color:var(--dsw-alias-warning,#d9a13b)}
.pvw-tip .pvw-off{padding:6px 12px 8px;font-size:11px;color:#8f9ec2;border-top:1px solid rgba(150,160,255,.18)}
.pvw-tip .pvw-auto{all:unset;cursor:pointer;float:right;padding:1px 8px;border-radius:9px;font-size:10.5px;color:#12141f;font-weight:700;background:linear-gradient(90deg,#ff4d6d,#ffcc4d,#4de0a0,#4aa8ff,#b06cff)}
.pvw-tip .pvw-auto.off{color:#9aa6c4;background:rgba(255,255,255,.07)}
.pvw-form{padding:10px 12px;display:grid;grid-template-columns:1fr;gap:8px;font-size:12.5px;color:var(--dsw-alias-text-2,#a7b1bf)}
.pvw-form label{display:grid;gap:3px}
.pvw-form input,.pvw-form select,.pvw-form textarea{background:var(--dsw-alias-fill-1,rgba(255,255,255,.05));border:1px solid var(--dsw-alias-border-1,rgba(255,255,255,.12));border-radius:6px;padding:5px 7px;color:var(--dsw-alias-text-1,#e6ebf2);font:inherit}
.pvw-form textarea{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:11.5px;line-height:1.5;resize:vertical}
.pvw-form .pvw-fmt{font-size:10.5px;color:var(--dsw-alias-text-3,#7f8899)}
.pvw-form select{color-scheme:dark}
.pvw-form select option{background:#1b2027;color:var(--dsw-alias-text-1,#e6ebf2);padding:4px 8px}
.pvw-form select option:checked{background:rgba(91,156,255,.26);color:var(--dsw-alias-text-1,#e6ebf2)}
.pvw-badge{flex:0 0 auto;margin-left:7px;font-size:10px;padding:1px 7px;border-radius:999px;border:1px solid rgba(150,160,255,.3);color:#a9b4cf}
.pvw-badge.g{border-color:rgba(77,224,160,.4);color:#4de0a0;background:rgba(77,224,160,.08)}
.pvw-g{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;padding:10px 12px 4px}
.pvw-t{border:1px solid #222736;background:#171a26;border-radius:9px;padding:7px 9px;min-width:0}
.pvw-t .tl{font-size:10.5px;color:#7d8494;margin-bottom:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pvw-t .tv{font-size:14px;font-weight:700;color:#e8eaf0;font-variant-numeric:tabular-nums;line-height:1.3;word-break:break-all}
.pvw-t .tv small{display:block;font-size:10px;color:#8d94a6;font-weight:400;margin-top:2px}
.pvw-t .pvw-y{font-style:normal;color:#8d94a6;font-weight:400;font-size:.82em;margin-right:1px}
.pvw-t.tg-g{background:rgba(77,224,160,.055);border-color:rgba(77,224,160,.22)}
.pvw-t.tg-g .tl{color:#7ce8bb}
.pvw-t.tg-g .tv{color:#4de0a0}
.pvw-t.tg-o{background:rgba(245,166,60,.055);border-color:rgba(245,166,60,.2)}
.pvw-t.tg-o .tl{color:#f0b465}
.pvw-t.tg-o .tv{color:#f5a63c}
.pvw-t.tg-b{background:rgba(74,168,255,.055);border-color:rgba(74,168,255,.2)}
.pvw-t.tg-b .tl{color:#8fc4ff}
.pvw-t.tg-b .tv{color:#7cc0ff}
.pvw-pr{display:flex;align-items:center;gap:6px;padding:6px 12px;font-size:11.5px;color:#c7cbd6;flex-wrap:wrap}
.pvw-lab{color:#7d8494;font-size:10.5px;flex:0 0 auto}
.pvw-chip{border-radius:6px;padding:2px 7px;font-size:11.5px;font-variant-numeric:tabular-nums}
.pvw-chip.pk{background:rgba(255,122,143,.12);border:1px solid rgba(255,122,143,.35);color:#ff9aa8}
.pvw-chip.il{background:rgba(111,224,208,.12);border:1px solid rgba(111,224,208,.35);color:#8ceade}
.pvw-dot{width:6px;height:6px;border-radius:50%;background:#6fe0d0;flex:0 0 auto}
.pvw-cdn{color:#6fe0d0;font-size:11.5px}
.pvw-sr{display:flex;align-items:center;gap:7px;padding:4px 12px 8px;font-size:12px;color:#c7cbd6;min-width:0}
.pvw-sr b{font-weight:600;color:#e8eaf0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pvw-sr .pvw-mdl2{color:#7cc0ff;flex:0 0 auto}
.pvw-ctr{display:flex;align-items:center;gap:6px;padding:0 12px 9px;font-size:11px;color:#7d8494;flex-wrap:wrap}
.pvw-cchip{display:inline-flex;align-items:center;gap:4px;border:1px solid #2c3242;border-radius:6px;padding:2px 8px;color:#9aa0b0;background:#14161f;font-size:11px}
button.pvw-cchip{cursor:pointer}
button.pvw-cchip:hover{border-color:#4aa8ff;color:#c7cbd6}
.pvw-inp{width:44px;background:transparent;border:none;border-bottom:1px solid #3a4152;color:#c7cbd6;font:inherit;font-size:11px;padding:0 2px;text-align:center}
.pvw-inp:focus{outline:none;border-bottom-color:#4aa8ff}
.pvw-link{all:unset;cursor:pointer;color:#9aa0b0}
.pvw-link:hover{color:#c7cbd6}
.pvw-ctr .pvw-sp{flex:1}
.pvw-ctr .pvw-hint{color:#565d6e;font-size:10.5px}
`;

    function injectStyle() {
      if (typeof document === 'undefined') return;
      if (document.querySelector(`style[data-plugin-css="${NS}"]`)) return;
      const tag = document.createElement('style');
      tag.dataset.plugin = NS;
      tag.dataset.pluginCss = NS;
      tag.textContent = CSS;
      document.head.appendChild(tag);
    }

    // ---- 会话快照读取（不同版本字段名会漂，逐个兜底） ----
    function rowFromRecord(id, record) {
      const p = (record && (record.projectionValues || record.projection)) || {};
      const ms = p.modelSelection || {};
      // 真机形状是 modelSelection = { lastUsed: {provider, model}, next: {...} }，
      // 直接读 modelSelection.provider 永远是空 —— 会话跟随就是这么失效的。
      const sel = ms.lastUsed || ms.next || ms;
      const usage = p.tokenUsage || p.usage || {};
      return {
        id: String(id || ''),
        title: String(p.title || p.name || record?.title || record?.displayTitle || ''),
        vendor: String(sel.provider || sel.providerId || ms.provider || p.provider || ''),
        model: String(sel.model || sel.modelId || ms.model || p.model || ''),
        tokens: {
          uncachedInputTokens: Number(usage.uncachedInputTokens) || 0,
          cacheReadTokens: Number(usage.cacheReadTokens) || 0,
          outputTokens: Number(usage.outputTokens) || 0,
        },
      };
    }

    /** 列表可能挂在 list 对象上，也可能要调 list()；容器字段也漂过 byId / items / summaries。 */
    function listRows(ctx) {
      const sessions = ctx?.sessions;
      let listLike = typeof sessions?.list === 'function' ? sessions.list() : sessions?.list;
      if (!listLike && typeof sessions?.listSnapshot === 'function') listLike = sessions.listSnapshot();
      if (!listLike) return [];
      const snap = typeof listLike.getSnapshot === 'function' ? listLike.getSnapshot() : listLike;
      const byId = snap && (snap.byId || snap.records);
      if (byId && typeof byId === 'object' && !Array.isArray(byId)) {
        return Object.entries(byId).map(([id, rec]) => rowFromRecord(id, rec)).filter((r) => r.id);
      }
      const arr = Array.isArray(snap?.items) ? snap.items
        : Array.isArray(snap?.summaries) ? snap.summaries
        : Array.isArray(snap) ? snap : null;
      if (!arr) return [];
      return arr.map((rec) => rowFromRecord(rec?.sessionId ?? rec?.id ?? '', rec)).filter((r) => r.id);
    }

    function sessionRows(ctx) {
      try { return listRows(ctx); } catch { return []; }
    }

    /** 自诊用：把「读到了什么结构」报回宿主，省得靠猜（只报键名，不报内容）。 */
    function keysOf(value, cap) {
      try { return Object.keys(value || {}).slice(0, cap || 16); } catch { return []; }
    }

    function sessionsDiag(ctx, props) {
      const out = { propsKeys: keysOf(props, 40), sessionsKeys: [], listType: '', snapKeys: [], recordKeys: [], projectionKeys: [], byIdCount: 0, hasSessionObject: false, faceKeys: [], modelSelectionKeys: [], lastUsedKeys: [], tokenUsageKeys: [], error: '' };
      try {
        const sessions = ctx?.sessions;
        out.sessionsKeys = keysOf(sessions);
        out.listType = typeof sessions?.list;
        const listLike = typeof sessions?.list === 'function' ? sessions.list() : sessions?.list;
        if (typeof sessions?.list === 'function') out.listCallKeys = keysOf(listLike);
        const snap = typeof listLike?.getSnapshot === 'function' ? listLike.getSnapshot() : listLike;
        out.snapKeys = keysOf(snap);
        const byId = snap && snap.byId;
        out.byIdCount = keysOf(byId).length;
        const first = byId ? Object.values(byId)[0] : null;
        out.recordKeys = keysOf(first);
        out.projectionKeys = keysOf(first && first.projectionValues);
        const sess = sessionObjectOf(ctx, props?.sessionId ?? '');
        out.hasSessionObject = !!sess;
        out.faceKeys = keysOf(sess?.projections);
        const ms = faceValue(sess, 'modelSelection');
        out.modelSelectionKeys = keysOf(ms);
        out.lastUsedKeys = keysOf(ms?.lastUsed);
        out.tokenUsageKeys = keysOf(faceValue(sess, 'tokenUsage'));
      } catch (e) {
        out.error = String((e && e.message) || e);
      }
      return out;
    }

    /** 官方读法（dsh-client-ui-conversation 的 shellFor 就是这么读的）：
     *  session.projections.faceOf('modelSelection').getSnapshot() */
    function faceValue(session, name) {
      try {
        const face = session?.projections?.faceOf?.(name);
        return typeof face?.getSnapshot === 'function' ? face.getSnapshot() : null;
      } catch { return null; }
    }

    function sessionObjectOf(ctx, sessionId) {
      try {
        const sessions = ctx?.sessions;
        if (sessionId && typeof sessions?.binding === 'function') {
          const bound = sessions.binding(sessionId);
          if (bound?.session) return bound.session;
        }
        return sessions?.sessionOf?.(ctx) ?? null;
      } catch { return null; }
    }

    /** 从 face 里取厂商/模型/token；modelSelection 的形状是 { lastUsed:{provider,model}, next:{...} }。 */
    function fromFaces(session) {
      const out = { vendor: '', model: '', tokens: null, ok: false };
      if (!session) return out;
      const ms = faceValue(session, 'modelSelection');
      const sel = (ms && (ms.lastUsed || ms.next)) || ms || {};
      const usage = faceValue(session, 'tokenUsage') || faceValue(session, 'usage');
      out.vendor = String(sel.provider || sel.providerId || (ms && ms.provider) || '');
      out.model = String(sel.model || sel.modelId || (ms && ms.model) || '');
      if (usage) {
        out.tokens = {
          uncachedInputTokens: Number(usage.uncachedInputTokens) || 0,
          cacheReadTokens: Number(usage.cacheReadTokens) || 0,
          outputTokens: Number(usage.outputTokens) || 0,
        };
      }
      out.ok = !!(out.vendor || out.model || out.tokens);
      return out;
    }

    function Beacon(props) {
      const sessionId = props?.sessionId ?? props?.session?.id ?? props?.info?.sessionId ?? props?.id ?? '';
      useEffect(() => {
        publishBeacon({ mounted: true, id: sessionId });
        let diagSent = false;
        const tick = () => {
          if (!autoRefresh) return; // 暂停自动刷新时连会话上报也不发：宿主收不到请求，也就不会被我们催着去刷余额
          const rows = sessionRows(beaconCtx);
          const face = fromFaces(sessionObjectOf(beaconCtx, sessionId));
          const listRow = rows.find((r) => r.id === sessionId) || null;
          publishBeacon({
            mounted: true,
            id: sessionId,
            title: listRow ? listRow.title : '',
            vendor: face.vendor || (listRow && listRow.vendor) || (props?.provider || ''),
            model: face.model || (listRow && listRow.model) || (props?.model || ''),
            tokens: face.tokens || (listRow && listRow.tokens) || { uncachedInputTokens: 0, cacheReadTokens: 0, outputTokens: 0 },
            rows,
          });
          if (!diagSent) {
            diagSent = true;
            try { reportToHost({ diag: { sessionId, rows: rows.length, ...sessionsDiag(beaconCtx, props) }, at: Date.now() }); } catch { /* 自诊失败无所谓 */ }
          }
        };
        tick();
        const timer = setInterval(tick, 1500);
        return () => {
          clearInterval(timer);
          publishBeacon({ mounted: false, id: '', title: '', vendor: '', model: '', tokens: null });
        };
      }, [sessionId]);
      return null;
    }
    let beaconCtx = null;

    exports.apply = apply;
    exports.name = NS;
    // 通行证清单：ctx 是门卫代理，只有登记过的服务才读得到；漏一个就抛「without inject」。
    exports.inject = ['slots', 'sessions', 'locale'];
    exports.__internals = {
      Readout, DetailSheet, ModelSheet, priceSourceText, money, tokensText, fmtTok, shortModel, pickVendor, sessionRows, langOf,
      publishBeacon, beacon, vendorOf, priceRows, setAutoRefresh, autoRefreshOn, readFallbackReason, fromFaces, sessionObjectOf, ZH, EN, CSS, ROUTE, NS,
    };
    // ---- 读数条 ----
    function vendorOf(data, id) {
      return (data && data.vendors || []).find((v) => v.id === id) || null;
    }

    function readFallbackReason(data, t) {
      const focused = data && data.focused;
      if (!focused) return t.loadFail;
      if (focused.fallback === 'no-conversation') return '';
      if (focused.fallback === 'no-vendor' || focused.fallback === 'local') return t.localSession;
      if (focused.vendor && vendorOf(data, focused.vendor) && !vendorOf(data, focused.vendor).supported) {
        return vendorOf(data, focused.vendor).reasonText || t.localSession;
      }
      if (focused.vendor) return t.fallback.replace('{v}', focused.vendor);
      return t.localSession;
    }

    function Readout({ data, viewing, sheet, onZone, wide, t, defaultVendor }) {
      const vendor = vendorOf(data, viewing);
      if (!data) return h('div', { className: 'pvw' }, h('span', { className: 'pvw-dim' }, '…'));
      if (!data.ok) return h('div', { className: 'pvw amber' }, h('span', { className: 'pvw-lamp' }), h('span', { className: 'pvw-dim' }, data.error ? t.loadFail : t.none));
      if (!vendor) return h('div', { className: 'pvw amber' }, h('span', { className: 'pvw-lamp' }), h('span', { className: 'pvw-dim' }, t.none));

      const focused = data.focused || {};
      const follows = !focused.fallback && focused.vendor === vendor.id;
      const cost = follows && focused.cost !== null && focused.cost !== undefined ? focused.cost : (vendor.today && vendor.today.cost) || 0;
      const costLabel = follows ? t.session : t.today;
      const costValue = follows ? focused.cost : (vendor.today && vendor.today.cost);
      const fallback = !follows && !focused.fallback;
      // 「默认」标签：只要这一格显示的是设置里的默认厂商就标出来，跟是不是回落无关。
      const isDefault = !!defaultVendor && vendor.id === defaultVendor;
      const tagTitle = fallback ? readFallbackReason(data, t) : t.defHere;
      const lampAmber = data.peakNow === true || !vendor.supported || !!focused.fallback;
      const priceKnown = vendor.price && vendor.price.known;

      if (!wide === false) { /* 宽窄都走同一套，窄栏靠 CSS 裁掉金额区 */ }
      const zones = [];
      zones.push(h('span', {
        key: 'mdl', className: 'pvw-zone pvw-mdl', 'data-zone': 'model', title: t.models, onClick: () => onZone('model'),
      },
        h('span', { className: 'pvw-lamp' }),
        h('b', { style: { fontWeight: 600 } }, (() => {
          const vname = (vendor.name || vendor.id).split('（')[0];
          const mdl = shortModel(follows ? focused.model : (vendor.currentModel || vendor.models[0] || ''));
          // 模型名未知时不写「·—」这种空占位，直接只报厂商名。
          return mdl && mdl !== '—' ? `${vname}·${mdl}` : vname;
        })()),
        isDefault ? h('span', { className: 'pvw-tag def', title: tagTitle, 'aria-label': tagTitle }, t.def) : null,
        h('span', { className: 'pvw-chev', 'aria-hidden': true }),
      ));
      zones.push(h('span', {
        key: 'bal', className: 'pvw-zone pvw-bal', 'data-zone': 'bal', title: t.available, onClick: () => onZone('bal'),
      },
        wide ? h('span', { className: 'pvw-dim' }, t.bal) : null,
        h('span', {}, vendor.supported ? money(vendor.total, vendor.currency) : t.noKey),
        wide ? h('span', { className: 'pvw-dim' }, costLabel) : null,
        h('span', { className: 'pvw-cost' }, money(costValue, vendor.currency)),
        h('span', { className: 'pvw-caret', 'aria-hidden': true }),
      ));
      const narrowOnly = wide === false;
      return h('div', { className: `pvw${lampAmber ? ' amber' : ''}` },
        narrowOnly ? h('span', {
          className: 'pvw-zone', 'data-zone': 'model', onClick: () => onZone('model'), title: `${vendor.name} · ${readFallbackReason(data, t) || t.models}`,
        }, h('span', { className: 'pvw-lamp' })) : zones,
      );
    }

    /** 单价行：峰/闲芯片 + 倒计时；单价没查到就整行不摆。 */
    function priceRows(vendor, data, t) {
      const price = vendor.price || {};
      if (!price.known) return null;
      const tier = (cls, label, row) => h('span', { className: `pvw-chip ${cls}` }, `${label} ${row.input} / ${row.cache} / ${row.output}`);
      return h('div', { className: 'pvw-pr' },
        h('span', { className: 'pvw-lab' }, t.perMillionShort),
        tier('pk', t.peak, price.peak),
        price.peakAware ? tier('il', t.idle, price.idle) : null,
        h('span', { className: 'pvw-dot', 'aria-hidden': true }),
        h('span', { className: 'pvw-cdn' }, `${data.peakNow ? t.peak : t.idle} · ${data.switchLabel ? `${data.switchLabel} → ${data.switchingTo === 'peak' ? t.peak : t.idle}` : ''}`),
      );
    }

    /** 计费明细 = C3 染色列组：四列 stat 格 + 单价芯片行 + 会话行 + 控制细行 + 页脚。
     *  总规则不变：读不到的格子整格不摆，不用「—」占位。 */
    function DetailSheet({ vendor, data, t, auto, onToggleAuto }) {
      const focused = data.focused || {};
      const follows = !focused.fallback && focused.vendor === vendor.id;
      const today = vendor.today || { cost: 0, tokens: {} };
      const acct = data.route === 'account' ? (data.account || {}) : null;
      const usage = (acct && acct.usage) || null;
      const sym = vendor.currency === 'USD' ? '$' : vendor.currency === 'CNY' ? '¥' : `${vendor.currency} `;
      const ym = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null
        : h('span', {}, h('i', { className: 'pvw-y' }, sym), Number(v).toFixed(2)));
      const sumTok = (tk) => (tk ? (Number(tk.uncachedInputTokens) || 0) + (Number(tk.cacheReadTokens) || 0) + (Number(tk.outputTokens) || 0) : 0);

      const [secDraft, setSecDraft] = useState(String(data.refreshSec || 120));
      const [holDraft, setHolDraft] = useState(() => (Array.isArray(data.holidays) ? data.holidays.join(', ') : ''));
      const [holEdit, setHolEdit] = useState(false);
      const [priceMsg, setPriceMsg] = useState('');
      const [priceBusy, setPriceBusy] = useState(false);

      const patch = useCallback((body) => {
        fetch(`${ROUTE}/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
      }, []);
      const commitSec = useCallback(() => {
        const v = Math.max(15, Math.round(Number(secDraft) || 120));
        setSecDraft(String(v));
        patch({ refreshSec: v });
      }, [secDraft, patch]);
      const commitHol = useCallback(() => {
        setHolEdit(false);
        const list = holDraft.split(/[,，\s]+/).map((s) => s.trim()).filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s));
        setHolDraft(list.join(', '));
        patch({ holidays: list });
      }, [holDraft, patch]);
      const refreshPrices = useCallback(() => {
        setPriceBusy(true);
        setPriceMsg('…');
        fetch(`${ROUTE}/prices`, { method: 'POST' }).then((r) => r.json()).then((json) => {
          if (!json || !json.ok) { setPriceMsg(t.pricesFail); return; }
          const done = json.vendors || {};
          const ids = Object.keys(done);
          const bad = ids.filter((id) => !done[id].ok);
          if (!bad.length) { setPriceMsg(t.pricesOk); return; }
          const nameOf = (id) => (vendorOf(data, id) || {}).name || id;
          const why = (id) => ((t.priceErr || {})[done[id].error]) || done[id].error || '?';
          setPriceMsg(`${t.pricesPart} ${ids.length - bad.length}/${ids.length}（${bad.map((id) => `${nameOf(id)}: ${why(id)}`).join(' · ')}）`);
        }).catch(() => setPriceMsg(t.pricesFail)).finally(() => setPriceBusy(false));
      }, [data, t]);

      const tile = (cls, label, value, small) => h('div', { key: label, className: `pvw-t${cls ? ` ${cls}` : ''}` },
        h('div', { className: 'tl' }, label),
        h('div', { className: 'tv' }, value, small ? h('small', {}, small) : null));
      const tiles = [];
      const vTotal = ym(vendor.total);
      if (vTotal) tiles.push(tile('tg-g', t.available, vTotal));
      const vToday = ym(today.cost);
      if (vToday !== null) tiles.push(tile('tg-o', t.today, vToday, usage && usage.today && usage.today.requests ? `${usage.today.requests} ${t.req}` : null));
      if (usage && usage.d30) {
        const v30 = ym(usage.d30.cost);
        if (v30 !== null) tiles.push(tile('tg-o', t.d30, v30, usage.d30.requests ? `${usage.d30.requests} ${t.req}` : null));
        const t30 = sumTok(usage.d30.tokens);
        if (t30 > 0) tiles.push(tile('tg-b', `${t.d30} ${t.tokens}`, fmtTok(t30)));
      }
      const vSpent = ym(acct && acct.totalCost !== null && acct.totalCost !== undefined ? acct.totalCost : (vendor.spent ?? vendor.usage));
      if (vSpent) tiles.push(tile('tg-o', t.spent, vSpent));
      const tokToday = usage ? sumTok(usage.today.tokens) : sumTok(today.tokens);
      if (tokToday > 0) tiles.push(tile('tg-b', `${t.today} ${t.tokens}`, fmtTok(tokToday)));
      if (follows && focused.cost !== null && focused.cost !== undefined) {
        const vSelf = ym(focused.cost);
        if (vSelf) tiles.push(tile('', t.sessionSelf, vSelf));
      }
      const vCash = ym(vendor.cash);
      if (vCash) tiles.push(tile('tg-g', t.cash, vCash));
      if (vendor.granted && Number(vendor.granted) > 0) {
        const vGr = ym(vendor.granted);
        if (vGr) tiles.push(tile('tg-g', t.granted, vGr));
      }

      return h(React.Fragment, null,
        h('h4', {}, vendor.name,
          h('span', { className: `pvw-badge${data.route === 'account' ? ' g' : ''}` }, data.route === 'account' ? t.badgeAccount : t.badgeKey),
          h('button', {
            type: 'button',
            className: `pvw-auto${auto ? '' : ' off'}`,
            onClick: onToggleAuto,
            'aria-pressed': auto ? 'true' : 'false',
            title: auto ? t.autoOnTip : t.autoOffTip,
          }, `${t.auto}${auto ? '' : ` · ${t.autoOff}`}`)),
        tiles.length ? h('div', { className: 'pvw-g' }, tiles) : null,
        priceRows(vendor, data, t),
        // token 数不在会话行重复摆：DSH 界面上已经有了。模型名前面挂标签，不然用户不知道后面是啥。
        h('div', { className: 'pvw-sr' },
          h('span', { className: 'pvw-lab' }, t.session),
          h('b', {}, focused.title || focused.id || '—'),
          focused.model ? h('span', { className: 'pvw-lab' }, t.model) : null,
          focused.model ? h('span', { className: 'pvw-mdl2' }, focused.model) : null),
        h('div', { className: 'pvw-ctr' },
          h('span', { className: 'pvw-cchip' }, t.interval, ' ',
            h('input', {
              className: 'pvw-inp', type: 'number', min: 15, value: secDraft,
              onChange: (e) => setSecDraft(e.target.value),
              onBlur: commitSec,
              onKeyDown: (e) => { if (e.key === 'Enter') e.currentTarget.blur(); },
            }), ' ', t.seconds),
          h('button', { type: 'button', className: 'pvw-cchip', disabled: priceBusy, onClick: refreshPrices }, `${t.refreshPrices}${priceMsg ? ` · ${priceMsg}` : ''}`),
          h('span', { className: 'pvw-cchip', title: t.holTip }, t.holidays, ' ',
            holEdit
              ? h('input', {
                className: 'pvw-inp', style: { width: 170 }, autoFocus: true, value: holDraft,
                onChange: (e) => setHolDraft(e.target.value),
                onBlur: commitHol,
                onKeyDown: (e) => { if (e.key === 'Enter') e.currentTarget.blur(); },
                placeholder: t.holPh,
              })
              : h('button', { type: 'button', className: 'pvw-link', onClick: () => setHolEdit(true) }, holDraft || '…')),
          h('span', { className: 'pvw-sp' }),
          h('span', { className: 'pvw-hint' }, t.ctrHint)),
        h('div', { className: 'pvw-note' }, `${data.route === 'account' ? t.srcAccount : t.srcKey} · ${priceSourceText(vendor.priceSource, t)} · ${t.updated} ${new Date(data.updatedAt).toLocaleTimeString()}`),
      );
    }

    function ModelSheet({ data, viewing, defaultVendor, t, onSwitch, onDefault }) {
      const rows = (data.vendors || []).map((vendor) => {
        const models = vendor.models || [];
        return h('div', { key: vendor.id, className: `pvw-row${vendor.id === viewing ? ' cur' : ''}` },
          h('button', { type: 'button', onClick: () => vendor.supported && onSwitch(vendor.id), title: vendor.supported ? '' : vendor.reasonText },
            h('span', { className: `pvw-lamp${vendor.supported ? '' : ' pvw-lamp-off'}` }),
            h('b', {}, vendor.name),
            vendor.supported ? h('b', {}, money(vendor.total, vendor.currency)) : h('span', { className: 'pvw-dim' }, vendor.reasonText),
            vendor.id === viewing ? h('span', { className: 'pvw-tag' }, t.viewing) : null,
            vendor.id === defaultVendor ? h('span', { className: 'pvw-tag def' }, t.def) : null,
          ),
          vendor.id === defaultVendor ? null : h('button', { type: 'button', className: 'pvw-dim', onClick: () => onDefault(vendor.id) }, t.setDef),
        );
      });
      const models = (vendorOf(data, viewing) || {}).models || [];
      return h(React.Fragment, null,
        h('h4', {}, t.models),
        h('div', { className: 'pvw-rows' }, rows),
        models.length > 0 ? h('div', { className: 'pvw-note', style: { borderTop: 'none' } }, `模型：${models.map(shortModel).join(' · ')}`) : null,
        h('div', { className: 'pvw-off' }, `${t.note}`),
      );
    }

    // ---- 侧栏那一格 ----
    function pickVendor(data, userPick, defaultVendor) {
      if (!data) return '';
      if (userPick && vendorOf(data, userPick)) return userPick;
      const focused = data.focused || {};
      if (focused.vendor) {
        const v = vendorOf(data, focused.vendor);
        if (v && v.supported) return focused.vendor;
      }
      const def = vendorOf(data, defaultVendor);
      if (def && def.supported) return defaultVendor;
      const first = (data.vendors || []).find((v) => v.supported);
      return first ? first.id : '';
    }

    function FooterCell({ wide, ctx }) {
      const t = langOf(ctx);
      const [data, setData] = useState(null);
      const [sheet, setSheet] = useState('');
      const [userPick, setUserPick] = useState('');
      const [defaultVendor, setDefaultVendor] = useState('deepseek');
      const [pos, setPos] = useState(null);
      const [auto, setAuto] = useState(() => autoRefreshOn());
      const rootRef = useRef(null);
      const retryRef = useRef(0);
      const runRef = useRef(null);
      const fetchTimer = useRef(0);
      const lastFocusKey = useRef('');

      // 信标跟随：焦点（会话 id/标题/厂商/模型）一变就防抖补一次上报取数，
      // 面板与那一格立刻跟上新会话；token 跳动不算焦点变化（否则流式期间狂刷）。
      // auto 关着时 beacon 的 tick 本身就停，这条跟随一起冻——与「自动刷新」同口径。
      useEffect(() => {
        const onChange = () => {
          const key = `${beacon.id}|${beacon.title}|${beacon.vendor}|${beacon.model}`;
          if (key === lastFocusKey.current) return;
          lastFocusKey.current = key;
          if (fetchTimer.current) clearTimeout(fetchTimer.current);
          fetchTimer.current = setTimeout(() => { if (runRef.current) runRef.current(); }, 400);
        };
        beaconListeners.add(onChange);
        return () => {
          beaconListeners.delete(onChange);
          if (fetchTimer.current) clearTimeout(fetchTimer.current);
        };
      }, []);

      useEffect(() => {
        let stop = false;
        const run = async () => {
          if (stop || !autoRefresh) return; // 暂停时连这一格的取数也停掉：余额、单价都不会自动更新
          try {
            const sessions = sessionRows(ctx);
            // 侧栏这一格未必读得到会话列表（作用域不同）：拿 dock 那份兜底，并把焦点会话补进去。
            const rows = Array.isArray(beacon.rows) && beacon.rows.length > sessions.length ? beacon.rows : sessions;
            const body = {
              sessions: (rows.length && rows.some((r) => r.id === beacon.id)) || !beacon.mounted || !beacon.id
                ? rows
                : [...rows, { id: beacon.id, title: beacon.title || '', vendor: beacon.vendor || '', model: beacon.model || '', tokens: beacon.tokens || {} }],
              focused: beacon.mounted && beacon.id ? beacon.id : '',
              fallbackReason: beacon.mounted ? (beacon.vendor ? '' : 'no-vendor') : 'no-conversation',
            };
            const res = await fetch(ROUTE, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(body),
              cache: 'no-store',
            });
            const json = await res.json();
            if (stop) return;
            setData(json);
            if (json && typeof json.defaultVendor === 'string') setDefaultVendor(json.defaultVendor);
            // 开关的真相在宿主那边：每次取数顺带同步回来，免得界面和宿主各说各话。
            if (json && typeof json.autoRefresh === 'boolean') { setAuto(json.autoRefresh); setAutoRefresh(json.autoRefresh); }
            retryRef.current = 0;
          } catch (e) {
            setData((prev) => ({ ok: false, error: String((e && e.message) || e), vendors: prev ? prev.vendors : [] }));
            retryRef.current = Math.min(FAST_RETRY.length - 1, retryRef.current + 1);
            setTimeout(run, FAST_RETRY[retryRef.current]);
          }
        };
        runRef.current = run;
        run();
        const timer = setInterval(run, POLL_MS);
        return () => { stop = true; clearInterval(timer); };
      }, [ctx]);

      const viewing = pickVendor(data, userPick, defaultVendor);
      const vendor = vendorOf(data, viewing);

      const onZone = useCallback((zone) => {
        setSheet((current) => (current === zone ? '' : zone));
      }, []);

      /** 面板顶上那个开关：关掉就别自动取数（连设置里的刷新间隔也不生效），开回来等宿主认了这个值再顺手刷一次。 */
      const toggleAuto = useCallback(() => {
        const next = !autoRefreshOn();
        setAuto(next);
        setAutoRefresh(next);
        const settle = (on) => {
          setAuto(on);
          setAutoRefresh(on);
          // 顺序要紧：先等宿主认了这个值再去取数。反过来的话那次取数会带着改动前的读数回来，
          // 把刚打开的开关当场又打回「已停」——真机点一下就撞上了。
          if (on && runRef.current) runRef.current();
        };
        fetch(`${ROUTE}/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ autoRefresh: next }),
        }).then((res) => res.json())
          .then((json) => settle(json && json.settings && typeof json.settings.autoRefresh === 'boolean' ? json.settings.autoRefresh : next))
          .catch(() => settle(next));
      }, []);

      // 面板位置：贴在读数条上方，用 fixed 避开侧栏的 overflow 裁切。
      useEffect(() => {
        if (!sheet) { setPos(null); return undefined; }
        const place = () => {
          const node = rootRef.current;
          if (!node) return;
          const rect = node.getBoundingClientRect();
          const width = Math.min(420, window.innerWidth - 24);
          const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
          setPos({ left, bottom: window.innerHeight - rect.top + 8, width });
        };
        place();
        window.addEventListener('resize', place);
        const off = setTimeout(place, 80);
        return () => { window.removeEventListener('resize', place); clearTimeout(off); };
      }, [sheet]);

      // 点别处 / Esc 关闭。
      useEffect(() => {
        if (!sheet) return undefined;
        const onDown = (e) => {
          const inCell = rootRef.current && rootRef.current.contains(e.target);
          const inTip = e.target.closest && e.target.closest('.pvw-tip');
          if (!inCell && !inTip) setSheet('');
        };
        const onKey = (e) => { if (e.key === 'Escape') setSheet(''); };
        document.addEventListener('mousedown', onDown);
        document.addEventListener('keydown', onKey);
        return () => {
          document.removeEventListener('mousedown', onDown);
          document.removeEventListener('keydown', onKey);
        };
      }, [sheet]);

      const switchTo = useCallback((id) => { setUserPick(id); setSheet(''); }, []);
      const setDefault = useCallback((id) => {
        setUserPick(id);
        fetch(`${ROUTE}/settings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ defaultVendor: id }),
        }).catch(() => {});
        setDefaultVendor(id);
      }, []);

      return h('div', { ref: rootRef, style: { position: 'relative', width: '100%' } },
        h(Readout, { data, viewing, sheet, onZone, wide: wide !== false, t, defaultVendor }),
        sheet && pos && vendor ? h('div', {
          className: 'pvw-tip',
          style: { position: 'fixed', left: `${pos.left}px`, bottom: `${pos.bottom}px`, width: `${pos.width}px`, maxHeight: 'calc(100vh - 120px)', overflowY: 'auto' },
        },
          sheet === 'bal'
            ? h(DetailSheet, { vendor, data, t, auto, onToggleAuto: toggleAuto })
            : h(ModelSheet, { data, viewing, defaultVendor, t, onSwitch: switchTo, onDefault: setDefault }),
        ) : null,
      );
    }

    // ---- 设置页那一节 ----
    /** 单价是哪来的、什么时候抓的；这次抓失败了也要如实写出来。 */
    function priceSourceText(src, t) {
      const when = (ms) => (ms ? new Date(ms).toLocaleString() : '');
      if (!src) return t.priceBuiltin;
      if (src.lastError && (!src.at || (src.lastTry && src.lastTry > src.at))) {
        return `${t.priceFailed}（${src.from || ''} · ${when(src.at)}）`;
      }
      return `${t.priceSrc} ${src.from || ''} · ${when(src.at)}`;
    }

    /** 把客户端注册结果回灌给宿主路由：排查「界面为什么没出现」时不必开浏览器控制台。 */
    function reportToHost(payload) {
      try {
        const body = JSON.stringify(payload);
        const post = () => fetch(`${ROUTE}/report`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          cache: 'no-store',
        });
        // 宿主路由可能比页面晚起来：不 ok 或网络失败都退避重试，最多三次。
        const attempt = (triesLeft) => {
          post()
            .then((res) => { if (!res.ok && triesLeft > 0) setTimeout(() => attempt(triesLeft - 1), 3000 + 4000 * (3 - triesLeft)); })
            .catch(() => { if (triesLeft > 0) setTimeout(() => attempt(triesLeft - 1), 3000 + 4000 * (3 - triesLeft)); });
        };
        attempt(3);
      } catch { /* 自报失败不影响界面 */ }
    }

    // 整个 apply 绝不往外抛：客户端插件抛错会被 runner 判成「插件加载失败」，
    // 桌面端会据此自动卸载插件、严重时界面进不去。宁可这一格不出现，也不能连累应用。
    function apply(ctx) {
      try {
        applyInner(ctx);
      } catch (e) {
        try {
          reportToHost({ ok: false, registered: [], problems: [`fatal: ${String((e && e.message) || e)}`], services: {}, at: Date.now() });
        } catch { /* 连自报都失败就算了 */ }
      }
    }

    function applyInner(ctx) {
      beaconCtx = ctx;
      const state = { registered: [], problems: [] };
      let services = {};
      try {
        services = {
          slots: typeof ctx.slots?.inject === 'function',
          register: typeof ctx.slots?.register === 'function',
          locale: !!ctx.locale,
          sessions: !!ctx.sessions,
        };
      } catch (e) {
        // ctx 上未注入的服务读一次就抛：探测本身也要兜住，不能因为探测把插件弄崩。
        services = { probeError: String((e && e.message) || e) };
      }
      const report = (final) => reportToHost({ ok: state.problems.length === 0, ...state, services, final: final === true, at: Date.now() });

      const attempt = (label, fn) => {
        try {
          ctx.effect(fn, `${NS}: ${label}`);
          state.registered.push(label);
        } catch (e) {
          state.problems.push(`${label}: ${String((e && e.message) || e)}`);
        }
      };
      // 槽位是延迟注册的：真正的报错发生在 thunk 里，所以这里也要抓并回报。
      const thunkGuard = (label, make) => () => {
        try {
          const disposer = make();
          state.registered.push(`slot:${label}`);
          report(false);
          return disposer;
        } catch (e) {
          state.problems.push(`slot ${label}: ${String((e && e.message) || e)}`);
          report(false);
          throw e;
        }
      };

      try {
        injectStyle();
        state.registered.push('style');
      } catch (e) {
        state.problems.push(`style: ${String((e && e.message) || e)}`);
      }
      attempt('footer', () => ctx.slots.inject('sidebar.footer.action', thunkGuard('footer', () => ctx.slots.register(
        { name: 'sidebar.footer.action', id: 'api-costbar', order: 110, label: () => langOf(ctx).label },
        (props) => h(FooterCell, { wide: props.wide !== false, ctx }),
      ))));
      attempt('beacon', () => ctx.slots.inject('conversation.composer.dock', thunkGuard('beacon', () => ctx.slots.register(
        { name: 'conversation.composer.dock', id: 'api-costbar-beacon', order: 5, label: 'API cost beacon' },
        (props) => h(Beacon, props),
      ))));
      // 设置页那一节没了：DSH 设置页零插件足迹，控件搬进面板底部细控制行。
      report(true);
    }
    return module.exports;
  },
});
