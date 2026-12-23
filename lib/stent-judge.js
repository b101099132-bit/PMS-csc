/* ============================================================
 *  stent-judge.js — 主動脈支架 24 小時內出院率「是否達標」判定
 *  2026-12-23。stent-24h.html 與 eras-audit.html 共用，兩頁結果一致。
 *  依「Cardiac ERAS 執行品質專案獎金實施辦法」v3 第四節：
 *    - 出院率達當年目標，且五項安全指標都達標，才算達標；其餘指標只監測。
 *    - 全年循路徑出院未滿 20 例：三項比率型安全指標（再入院、72 小時返診、穿刺處併發症）不自動判定，
 *      有發生時改列例數，由查核者逐案檢討後填入是否達標。
 *    - 停損歸到發生的那一季：死亡或重大不良事件算在個案手術日所屬的季；
 *      比率型安全指標連續兩季未達標，停損算在第二季。停損的那一季，出院率視為未達標。
 *    - 當期沒有符合選案標準的支架個案時，此項不列入。
 *  ★2026-12-23 第二版（結算前補強）：
 *    - 資料沒填不等於沒發生。0 例算達標的前提：循路徑出院個案的該項安全指標都已填「否」或「無」；
 *      空白列「待補資料」。出院未滿 30 日者先以已知結果判定（空白不算待補），另註明例數。
 *      術後追蹤頁「30天再入院」填「是」、但支架頁沒填是否非計畫性 → 一律列待補。
 *    - 該期只要有支架個案未完成選案評估，或符合選案但沒有離院時間或路徑結果，這一項就是「待補資料」，
 *      不直接當成「不列入」；全部評估完且確實沒有符合者，才算不列入。
 *    - 逐案檢討結果會記下當時的發生個案；之後個案有增減，就回到「待查核者判定」。
 *  輸入：cases＝stentList 的個案（sv＝五項安全指標各自 'Y' 有｜'N' 否／無｜'' 未填；under30＝出院未滿 30 日；readmitAsk＝術後追蹤填有再入院但未填是否非計畫性）
 *        targets＝ST_TARGETS；reviews＝{ 季別或 Y年: { readmit:{met,note,cases:[pk]}, ed72, access, by, at } }
 *  scope：'116Q1'（季）｜'Y116'（全年）｜'all'
 * ============================================================ */
(function (g) {
  const SAFETY = [
    ['readmit', '30日內非計畫性再入院率'], ['ed72', '出院後72小時內急診返診率'], ['access', '穿刺處併發症發生率'],
    ['icuRe', '出院後非計畫性再入住加護病房'], ['death', '30日內死亡或提早出院相關重大不良事件']
  ];
  const RATE_KEYS = ['readmit', 'ed72', 'access'];
  const SHORT = { readmit: '30日內非計畫性再入院', ed72: '出院後72小時內急診返診', access: '穿刺處併發症', icuRe: '出院後非計畫性再入住加護病房', death: '30日內死亡或重大不良事件' };
  const SMALL_N = 20;
  const OLD = { readmit: 'readmitUnplanned', ed72: 'ed72', access: 'access', icuRe: 'icuRe', death: 'death' };
  /* 某個案某項安全指標：'Y' 有發生｜'N' 已填否／無｜'' 未填（舊格式只有布林值時，true＝Y，其餘視為未填） */
  function svOf(c, key) { if (c.sv) return c.sv[key] || ''; return c[OLD[key]] ? 'Y' : ''; }
  const EVENT_OF = {}; SAFETY.forEach(([k]) => { EVENT_OF[k] = c => svOf(c, k) === 'Y'; });

  function prevQ(q) { const m = /^(\d+)Q(\d)$/.exec(q); if (!m) return ''; let y = +m[1], k = +m[2] - 1; if (k < 1) { k = 4; y--; } return y + 'Q' + k; }
  function rocOf(scope) { let m = /^(\d+)Q\d$/.exec(scope); if (m) return +m[1]; m = /^Y(\d+)$/.exec(scope); return m ? +m[1] : null; }
  function isQuarter(scope) { return /^\d+Q\d$/.test(scope); }
  function inScope(c, scope) { if (scope === 'all') return true; const m = /^Y(\d+)$/.exec(scope); return m ? String(c.q).indexOf(m[1] + 'Q') === 0 : c.q === scope; }
  function scopeLabel(scope) { let m = /^(\d+)Q(\d)$/.exec(scope); if (m) return m[1] + ' 年第 ' + m[2] + ' 季'; m = /^Y(\d+)$/.exec(scope); return m ? m[1] + ' 年全年' : '全部'; }

  function indOf(cs) {
    const pd = cs.filter(c => c.outcome === '循路徑出院'), el = cs.filter(c => c.eligible === true);
    const r = (a, b) => b ? Math.round(a / b * 1000) / 10 : null;
    const cnt = (arr, f) => arr.filter(f).length;
    return {
      n: cs.length, pd: pd.length, el: el.length, pdCases: pd,
      dc24: { a: cnt(el, c => c.within24 === true), b: el.length },
      assess: { a: cnt(cs, c => c.assessed), b: cs.length },
      check: { a: cnt(pd, c => c.chkPass), b: pd.length },
      readmit: { a: cnt(pd, EVENT_OF.readmit), b: pd.length },
      ed72: { a: cnt(pd, EVENT_OF.ed72), b: pd.length },
      access: { a: cnt(pd, EVENT_OF.access), b: pd.length },
      icuRe: { a: cnt(pd, EVENT_OF.icuRe), b: pd.length, count: true },
      death: { a: cnt(pd, EVENT_OF.death), b: pd.length, count: true },
      abort: { a: cnt(el, c => c.outcome === '路徑中止'), b: el.length },
      fu: { a: cnt(pd, c => c.fuDone), b: pd.length },
      elig: { a: el.length, b: cs.length },
      r
    };
  }
  /* 該年循路徑出院累計例數（判斷是否未滿 20 例） */
  function yearPd(cases, roc) { return roc == null ? null : cases.filter(c => String(c.q).indexOf(roc + 'Q') === 0 && c.outcome === '循路徑出院').length; }
  /* 某項安全指標資料未填的循路徑出院個案：空白且已滿 30 日；或術後追蹤已填有再入院、卻沒填是否非計畫性（不論是否滿 30 日） */
  function missingOf(pd, key) { return pd.filter(c => svOf(c, key) === '' && (!c.under30 || (key === 'readmit' && c.readmitAsk))); }
  function sameSet(a, b) { if (!Array.isArray(a) || a.length !== b.length) return false; const x = a.slice().sort(), y = b.slice().sort(); return x.every((v, i) => v === y[i]); }

  /* 五項安全指標在某範圍的判定。met：true 達標｜false 未達標｜null 尚不能判定（mode：incomplete 待補資料、manual 待查核者判定、na 無目標） */
  function safetyOf(cases, targets, reviews, scope) {
    const roc = rocOf(scope), cs = cases.filter(c => inScope(c, scope)), k = indOf(cs);
    const small = roc != null && yearPd(cases, roc) < SMALL_N, rv = (reviews && reviews[scope]) || {};
    return SAFETY.map(([key, label]) => {
      const x = k[key], t = (targets && targets[key]) || {}, tv = roc != null ? t[roc] : undefined;
      const events = k.pdCases.filter(EVENT_OF[key]), missing = missingOf(k.pdCases, key);
      const o = { key, label, a: x.a, b: x.b, target: tv, events, missing, mode: 'auto', met: null, review: rv[key] || null, stale: null, rate: x.b ? Math.round(x.a / x.b * 1000) / 10 : null };
      if (tv === undefined) { o.mode = 'na'; return o; }
      if (RATE_KEYS.indexOf(key) < 0) {   // 例數型：已超過上限就確定未達標；否則資料要填完才算達標
        o.mode = 'count';
        if (x.a > tv) { o.met = false; return o; }
        if (missing.length) { o.mode = 'incomplete'; return o; }
        o.met = true; return o;
      }
      if (missing.length) { o.mode = 'incomplete'; return o; }
      if (x.a === 0) { o.met = true; return o; }
      if (small) {   // 逐案檢討；檢討當時的發生個案與現在不同 → 回到待判定
        o.mode = 'manual';
        const r = o.review, now = events.map(c => c.pk);
        if (r && (r.met === 'Y' || r.met === 'N')) {
          if (sameSet(r.cases, now)) o.met = r.met === 'Y';
          else o.stale = { then: Array.isArray(r.cases) ? r.cases.length : null, now: now.length };
        }
        return o;
      }
      o.met = x.a / x.b * 100 <= tv; return o;
    });
  }

  /* 某一季是否啟動停損（只看該季） */
  function stopOf(cases, targets, reviews, q) {
    const reasons = [];
    if (!isQuarter(q)) return { on: false, reasons };
    const cs = cases.filter(c => c.q === q && c.outcome === '循路徑出院');
    const deaths = cs.filter(EVENT_OF.death).length;
    if (deaths) reasons.push('本季個案發生死亡或與提早出院相關之重大不良事件 ' + deaths + ' 例');
    const pq = prevQ(q), now = safetyOf(cases, targets, reviews, q), before = safetyOf(cases, targets, reviews, pq);
    RATE_KEYS.forEach((key, i) => { if (now[i].met === false && before[i].met === false) reasons.push(now[i].label + '連續兩季（' + scopeLabel(pq) + '、' + scopeLabel(q) + '）未達標'); });
    return { on: reasons.length > 0, reasons };
  }

  /* 出院率這一項的總判定。
   * status：met｜unmet｜incomplete（待補資料）｜pending（待查核者判定）｜unlisted（全部評估完且無符合選案個案，不列入）｜na（該年無目標或非單一年度）
   * outcomes：補齊或判定後可能的結果（met／unmet／unlisted），供結算表列出核發比例的可能值 */
  function verdict(cases, targets, reviews, scope) {
    const roc = rocOf(scope), cs = cases.filter(c => inScope(c, scope)), k = indOf(cs);
    const out = { scope, roc, n: cs.length, k, yearPd: yearPd(cases, roc), small: false, dc: null, safety: [], stop: { on: false, reasons: [] }, stopQuarters: [],
      status: 'na', met: null, reasons: [], pending: [], missing: { unassessed: [], elig: [], safety: [], total: 0 }, under30: 0, outcomes: [] };
    const tv = roc != null && targets && targets.dc24 ? targets.dc24[roc] : undefined;
    if (roc == null || tv === undefined) return out;
    out.small = out.yearPd < SMALL_N;
    const rate = k.dc24.b ? Math.round(k.dc24.a / k.dc24.b * 1000) / 10 : null;
    out.dc = { a: k.dc24.a, b: k.dc24.b, rate, target: tv, met: rate != null ? rate >= tv : null };
    out.safety = safetyOf(cases, targets, reviews, scope);
    out.under30 = k.pdCases.filter(c => c.under30).length;
    if (isQuarter(scope)) out.stop = stopOf(cases, targets, reviews, scope);
    else [1, 2, 3, 4].forEach(i => { const q = roc + 'Q' + i; if (stopOf(cases, targets, reviews, q).on) out.stopQuarters.push(q); });
    // 待補資料
    out.missing.unassessed = cs.filter(c => !c.assessed);
    out.missing.elig = cs.filter(c => c.eligible === true && (c.within24 == null || !c.outcome));
    out.missing.safety = out.safety.filter(s => s.missing.length).map(s => ({ key: s.key, label: s.label, short: SHORT[s.key], cases: s.missing }));
    out.missing.total = out.missing.unassessed.length + out.missing.elig.length + out.missing.safety.reduce((a, s) => a + s.cases.length, 0);
    // 已知的未達標原因、待判定事項（資料待補時也列出，供檢討）
    if (k.el && out.dc.met === false) out.reasons.push('出院率 ' + rate + '% 低於目標 ' + tv + '%');
    out.safety.forEach(s => {
      if (s.met === false) out.reasons.push(s.label + (s.mode === 'manual' ? '經查核者檢討判定未達標' : '未達標') + '（' + s.a + '／' + s.b + '）');
      else if (s.mode === 'manual' && s.met === null) out.pending.push(s.label + '發生 ' + s.a + ' 例，' + (s.stale ? '檢討後發生個案有增減，請重新檢討' : '待查核者逐案檢討後判定'));
    });
    if (out.stop.on) out.reasons.push('停損機制啟動：' + out.stop.reasons.join('；'));
    const definite = out.stop.on || out.safety.some(s => s.mode === 'count' && s.met === false);   // 補資料也改變不了的未達標
    if (out.missing.total) { out.status = 'incomplete'; out.outcomes = definite ? ['unmet'] : (k.el ? ['met', 'unmet'] : ['met', 'unmet', 'unlisted']); return out; }
    if (!k.el) { out.status = 'unlisted'; out.outcomes = ['unlisted']; return out; }
    if (out.reasons.length) { out.status = 'unmet'; out.met = false; out.outcomes = ['unmet']; }
    else if (out.pending.length) { out.status = 'pending'; out.outcomes = ['met', 'unmet']; }
    else { out.status = 'met'; out.met = true; out.outcomes = ['met']; }
    return out;
  }

  g.StentJudge = { SAFETY, SHORT, RATE_KEYS, SMALL_N, EVENT_OF, svOf, prevQ, rocOf, isQuarter, inScope, scopeLabel, indOf, yearPd, missingOf, safetyOf, stopOf, verdict };
})(typeof window !== 'undefined' ? window : globalThis);
