/* 📐 Рамки для браузера: те же признаки и та же оценка, что считает бот.
 *
 * Зачем отдельный файл. Страница графика живёт на GitHub Pages и данные берёт прямо у Binance —
 * значит считать она должна сама, никакого сервера рядом нет. Это третья реализация формул после
 * лаборатории (lab.html) и бота (bot/strategy.py), и молча разойтись ей нельзя: тест
 * tests/test_chart_frames.py прогоняет этот файл в node и сверяет каждое число с питоном на одних
 * и тех же свечах. Разойдутся — упадёт тест, а не твоя торговля.
 *
 * Формулы взяты построчно из боевого кода: признаки из backtest/calibrate.py (features), окно из
 * bot/strategy.py (pre_stat), рост объёма — vol_growth, поток — flow_feats. Любая правка здесь —
 * правка там же, и наоборот.
 *
 * Свеча везде одна и та же: [время_мс, open, high, low, close, оборот_в_деньгах].
 */
(function (root) {
  "use strict";
  const H1 = 3600000;

  const med = (a) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0);
  const r1 = (v) => (v === null || v === undefined ? null : Math.round(v * 10) / 10);
  const r2 = (v) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);

  /** Значение ряда метрик на момент t: последняя точка не позже него. */
  function at(rows, t, col) {
    let v = null;
    for (const r of rows || []) {
      if (r[0] <= t) v = r[col]; else break;
    }
    return v === undefined ? null : v;
  }

  /** 🌊 Объём и ход цены в окне перед моментом — построчно как pre_stat в bot/strategy.py. */
  function preStat(h1, tMs, winH) {
    let rows = h1.filter((k) => k[0] + H1 <= tMs);
    rows = rows.slice(-14 * 24);
    const n = rows.length;
    if (n < 3) return { pvol: null, pramp: null, pch: null };
    const w = Math.min(Math.max(1, Math.round(winH)), n >> 1);
    const vol = rows.map((k) => k[5]), px = rows.map((k) => k[4]);
    let v1 = 0, v2 = 0;
    for (let i = n - w; i < n; i++) v1 += vol[i];
    for (let i = n - 2 * w; i < n - w; i++) v2 += vol[i];
    const sums = [];
    let run = 0;
    for (let i = 0; i < n; i++) {
      run += vol[i];
      if (i >= w) run -= vol[i - w];
      if (i >= w - 1) sums.push(run);
    }
    const m = med(sums);
    const base = px[n - w];
    return { pvol: m > 0 ? r2(v1 / m) : null, pramp: v2 > 0 ? r2(v1 / v2) : null,
             pch: base ? r2((px[n - 1] / base - 1) * 100) : null };
  }

  /** 📶 Рост объёма: пробег, сила, ускорение — как vol_growth в bot/strategy.py. */
  function volGrowth(h1, tMs, tfH, bars) {
    tfH = tfH || 1; bars = bars || 12;
    const out = { g_run: 0, g_gain: 0, g_acc: 0 };
    const need = (bars + 1) * tfH;
    const hv = [];
    for (let h = 0; h < need; h++) {
      let v = 0;
      for (const k of h1) if (k[0] <= tMs - h * H1 && k[0] > tMs - (h + 1) * H1) v += k[5];
      hv.push(v);
    }
    if (hv.length < need) return out;
    const seq = [];
    for (let b = bars; b >= 0; b--) {
      let v = 0;
      for (let j = 0; j < tfH; j++) v += hv[b * tfH + j] || 0;
      seq.push(v);
    }
    const rs = [];
    for (let i = seq.length - 1; i > 0; i--) {
      if (!(seq[i] > seq[i - 1] && seq[i - 1] > 0)) break;
      rs.unshift(Math.log(seq[i] / seq[i - 1]));
    }
    if (!rs.length) return out;
    const mean = rs.reduce((a, b) => a + b, 0) / rs.length;
    out.g_run = rs.length;
    out.g_gain = (Math.exp(mean) - 1) * 100;
    out.g_acc = mean > 0 ? rs[rs.length - 1] / mean : 0;
    return out;
  }

  /** 🟩🔗 Доля зелёных свечей и серия одного цвета подряд — как trend_feats в bot/strategy.py.
   *
   *  Накопительные рамки говорят, НАСКОЛЬКО ушла цена, эти — НАСТОЙЧИВО ли она идёт.
   *  Серия со знаком: +4 это четыре зелёных подряд, −4 четыре красных.
   */
  function trendFeats(bars, tMs, stepMs, n, suffix) {
    const out = {}; out["c_g" + suffix] = null; out["c_r" + suffix] = null;
    const frm = tMs - n * stepMs;
    let win = (bars || []).filter((k) => +k[0] > frm && +k[0] <= tMs && k.length > 4);
    if (!win.length) return out;
    win = win.slice(-n);
    const col = win.map((k) => +k[4] > +k[1]);
    out["c_g" + suffix] = col.filter(Boolean).length / col.length * 100;
    const up = col[col.length - 1];
    let run = 0;
    for (let i = col.length - 1; i >= 0 && col[i] === up; i--) run++;
    out["c_r" + suffix] = up ? run : -run;
    return out;
  }

  /** Получасовые свечи из минутных: готовых получасовых у страницы, как и у бота, нет. */
  function halfHours(minutes) {
    const b = new Map();
    for (const k of minutes || []) {
      if (!k || k.length < 5) continue;
      const t0 = Math.floor(+k[0] / 1800000) * 1800000;
      const cur = b.get(t0);
      if (!cur) b.set(t0, [t0, +k[1], +k[2], +k[3], +k[4]]);
      else { cur[2] = Math.max(cur[2], +k[2]); cur[3] = Math.min(cur[3], +k[3]); cur[4] = +k[4]; }
    }
    return [...b.keys()].sort((x, y) => x - y).map((t) => b.get(t));
  }

  /** 📉⏳ Где внутри движения мы сейчас — как swing_feats в bot/strategy.py.
   *
   *  Накопительные рамки не отличают «растёт сейчас» от «выросло и уже падает»: монета сложилась
   *  обратно, а разгон за сутки ещё часами читает прежние проценты. Эти две рамки для того и
   *  нужны. Считаем по ценам ЗАКРЫТИЯ, как лаборатория, — расходиться с ней нельзя.
   */
  // Часовые до минутного хвоста плюс сам хвост. Экстремум ищется по точкам ряда, поэтому густота
  // ряда — это само число: бот и лаборатория берут здесь минутки, значит и линия на графике тоже,
  // иначе она рисует не то, по чему принимается решение.
  function fineSeries(h1, mins) {
    if (!mins || !mins.length) return h1;
    const cut = +mins[0][0];
    return (h1 || []).filter(r => +r[0] < cut).concat(mins);
  }

  function swingFeats(h1, tMs, winH, kind) {
    const out = { back_pk: null, peak_h: null };
    const frm = tMs - Math.round(winH) * H1;
    const win = (h1 || []).filter((k) => +k[0] >= frm && +k[0] <= tMs && +k[4] > 0);
    if (win.length < 2) return out;
    let hi = -Infinity, lo = Infinity, tHi = 0, tLo = 0;
    for (const k of win) {
      const c = +k[4];
      if (c > hi) { hi = c; tHi = +k[0]; }
      if (c < lo) { lo = c; tLo = +k[0]; }
    }
    const last = win[win.length - 1], px = +last[4];
    if (!(hi > lo)) return out;
    const up = kind !== "dump";
    const back = up ? (hi - px) / (hi - lo) : (px - lo) / (hi - lo);
    out.back_pk = Math.max(0, Math.min(100, back * 100));
    out.peak_h = (+last[0] - (up ? tHi : tLo)) / H1;
    return out;
  }

  /** 🥊🐋💸📉 Кто двигает цену — как flow_feats в bot/strategy.py. */
  function flowFeats(h1, flow, tMs, funding, winH, basis) {
    const out = { k_agr: null, k_whale: null, k_fund: null, k_divg: null, k_basis: null };
    if (funding !== null && funding !== undefined) out.k_fund = funding * 100;
    // 📐 Базис приходит готовым числом (премиум-индекс в долях) — переводим в проценты, как это
    // делает flow_export.py для базы лаборатории. Ноль значащий, поэтому проверяем именно на
    // отсутствие, а не на ложность.
    if (basis !== null && basis !== undefined && Number.isFinite(basis)) out.k_basis = basis * 100;
    let cur = null;
    const past = [];
    for (const r of flow || []) {
      if (r[0] > tMs) continue;
      const size = r[1] > 0 ? r[3] / r[1] : 0;
      if (r[0] > tMs - 24 * H1) past.push(size);
      cur = [r[2], r[3], size];
    }
    if (cur) {
      const [taker, quote, size] = cur;
      if (quote > 0) out.k_agr = (100 * taker) / quote;
      const prev = past.slice(0, -1).filter((x) => x > 0);
      if (size > 0 && prev.length) out.k_whale = size / (prev.reduce((a, b) => a + b, 0) / prev.length);
    }
    const w = Math.max(1, Math.round(winH || 4));
    const pastH = h1.filter((k) => k[0] <= tMs);
    if (pastH.length > 2 * w) {
      const sum = (a, b) => pastH.slice(a, b).reduce((s, k) => s + k[5], 0);
      const nowV = sum(pastH.length - w, pastH.length);
      const prevV = sum(pastH.length - 2 * w, pastH.length - w);
      const a = pastH[pastH.length - 1][4], b = pastH[pastH.length - 1 - w][4];
      if (prevV > 0 && b > 0) out.k_divg = (a / b - 1) * 100 - (nowV / prevV - 1) * 100;
    }
    return out;
  }

  /** Все признаки монеты на момент часовой свечи — построчно как features в backtest/calibrate.py. */
  function featsAt(data, tMs, winH, kind) {
    const h1 = data.h1 || [];
    const past = h1.filter((k) => k[0] <= tMs);
    if (past.length < 48) return null;
    const px = past[past.length - 1][4];
    const f = {};
    const ch = (h) => {
      const ref = past.filter((k) => k[0] + H1 <= tMs - h * H1);
      return ref.length ? r1((px / ref[ref.length - 1][4] - 1) * 100) : null;
    };
    const week = past.filter((k) => k[0] >= tMs - 7 * 24 * H1);
    const hi = Math.max(...week.map((k) => k[2])), lo = Math.min(...week.map((k) => k[3]));
    const q = past.filter((k) => k[0] >= tMs - 90 * 24 * H1);
    const qHi = q.length ? Math.max(...q.map((k) => k[2])) : 0;
    const qLo = q.length ? Math.min(...q.map((k) => k[3])) : 0;
    const near = past.slice(-48);
    const rng = near.filter((k) => k[1]).map((k) => ((k[2] - k[3]) / k[1]) * 100).sort((a, b) => a - b);
    const h7 = past.filter((k) => k[0] >= tMs - 7 * 24 * H1).map((k) => k[5]);
    const h30 = past.filter((k) => k[0] >= tMs - 30 * 24 * H1).map((k) => k[5]);
    const sigH = past[past.length - 1][5];
    const day = past.slice(-25, -1).map((k) => k[5]);
    const daySum = day.reduce((a, b) => a + b, 0);

    f.ch_1h = ch(1); f.ch_4h = ch(4); f.ch_24h = ch(24); f.ch_30d = ch(30 * 24);
    f.week_pos = hi > lo ? r1(((px - lo) / (hi - lo)) * 100) : null;
    f.from_week_hi = r1((px / hi - 1) * 100);
    f.q_days = q.length ? Math.round((tMs - q[0][0]) / (24 * H1)) : 0;
    f.q_pos = qHi > qLo ? r1(((px - qLo) / (qHi - qLo)) * 100) : null;
    f.from_q_hi = qHi ? r1((px / qHi - 1) * 100) : null;
    f.over_q_lo = qLo ? r1((px / qLo - 1) * 100) : null;
    f.nerv = rng.length ? Math.round(rng[rng.length >> 1] * 1000) / 1000 : null;
    f.dead = near.length
      ? Math.round((near.filter((k) => k[1] && (Math.abs(k[4] - k[1]) / k[1]) * 100 < 0.05).length / near.length) * 100)
      : null;
    f.nov = near.length ? Math.round((near.filter((k) => !k[5]).length / near.length) * 100) : null;
    f.v_rec7 = h7.length && Math.max(...h7) ? r2(sigH / Math.max(...h7)) : null;
    f.v_rec30 = h30.length && Math.max(...h30) ? r2(sigH / Math.max(...h30)) : null;
    f.v_norm7 = med(h7) ? r1(sigH / med(h7)) : null;
    f.v_med7 = h7.length ? Math.round(med(h7) * 1000) / 1000 : null;
    f.vol_x = daySum ? r1(past[past.length - 1][5] / (daySum / day.length)) : null;
    f.oi_now = at(data.oi, tMs, 1);
    const oiOld = at(data.oi, tMs - H1, 1);
    f.oi_1h = f.oi_now && oiOld ? r1((f.oi_now / oiOld - 1) * 100) : null;
    f.long_all = r1(at(data.ls, tMs, 1));

    Object.assign(f, preStat(h1, tMs + H1, winH || 4));
    Object.assign(f, volGrowth(h1, tMs, data.volTf || 1, 12));
    Object.assign(f, flowFeats(h1, data.flow, tMs, at(data.funding, tMs, 1), winH || 4,
                               at(data.prem, tMs, 1)));
    Object.assign(f, swingFeats(fineSeries(h1, data.m1), tMs, winH || 4, kind));
    const nw = Math.max(2, Math.round(winH || 4));
    Object.assign(f, trendFeats(h1, tMs, H1, nw, "60"));
    Object.assign(f, trendFeats(halfHours(data.m1), tMs, H1 / 2, nw * 2, "30"));
    f.nervK = f.nerv; f.deadF = f.dead; f.twinF = 0;
    f.force = f.ch_24h === null ? null : Math.abs(f.ch_24h);
    for (const [k, v] of Object.entries(data.mkt ? data.mkt(tMs) || {} : {})) f["m_" + k] = v;
    return f;
  }

  /** ⚖️ Оценка по весам — построчно как Scheme.score в bot/strategy.py. */
  function scoreWith(set, feat) {
    const parts = [];
    let total = 0, cut = null;
    for (const [key, sc] of Object.entries((set && set.s) || {})) {
      if (!sc.on) continue;
      const v = feat[sc.field];
      if (v === null || v === undefined) { parts.push({ key, sc, v: null, pts: 0 }); continue; }
      const lo = +sc.lo, hi = +sc.hi;
      if (sc.cutLo && v < lo) cut = cut || `${sc.label}: ${v} ниже ${lo}`;
      if (sc.cutHi && v > hi) cut = cut || `${sc.label}: ${v} выше ${hi}`;
      if (sc.cutMid && v >= lo && v <= hi) cut = cut || `${sc.label}: ${v} между ${lo} и ${hi}`;
      const w = +sc.w || 0;
      const pts = v > hi ? w : v < lo ? -w : 0;
      total += pts;
      parts.push({ key, sc, v, pts });
    }
    return { total, cut, parts };
  }

  /** Ответы Binance → то, что ждут рамки. Разбор живёт тут, а не на странице: он ломается первым
   *  при любой правке, и его надо проверять тестом, а не глазами. */
  // 📶 Минутные свечи, сложенные в часовые корзины НАРАСТАЮЩИМ итогом: для каждой минуты — как
  // выглядел бы её час, оборвись он на этой минуте. Нужно, чтобы оценка двигалась чаще раза в час:
  // монета за час успевает дважды сходить на три процента и забрать тейк со стопом, а рамки роста
  // объёма, потока и окна считаются по часовой свече и всё это время стоят на месте.
  //
  // Бот собирает такой же хвост (bot/autobot.py, _minute_tail), а лаборатория пересчитывает ровно
  // эти рамки по минутному пути (backtest/lab.html, featOfAt). Корзины выровнены по часам биржи.
  function foldMinutes(kl) {
    const num = (x) => (x === null || x === undefined ? 0 : +x);
    const out = [];
    let cur = null;
    for (const k of kl || []) {
      if (!k || k.length < 11) continue;
      const t = num(k[0]), h0 = Math.floor(t / H1) * H1;
      if (!cur || cur.t !== h0) {
        cur = { t: h0, o: num(k[1]), hi: num(k[2]), lo: num(k[3]), v: 0, n: 0, tb: 0 };
      } else {
        cur.hi = Math.max(cur.hi, num(k[2]));
        cur.lo = Math.min(cur.lo, num(k[3]));
      }
      cur.v += num(k[7]);
      cur.n += num(k[8]);
      cur.tb += num(k[10]);
      out.push({ t, row: [cur.t, cur.o, cur.hi, cur.lo, num(k[4]), cur.v],
                 flow: [cur.t, cur.n, cur.tb, cur.v] });
    }
    return out;
  }

  function fromBinance(kl, oi, ls, fund, volTf) {
    const num = (x) => (x === null || x === undefined ? 0 : +x);
    return {
      h1: (kl || []).map((k) => [num(k[0]), num(k[1]), num(k[2]), num(k[3]), num(k[4]), num(k[7])]),
      flow: (kl || []).filter((k) => k && k.length > 10)
        .map((k) => [num(k[0]), num(k[8]), num(k[10]), num(k[7])]),
      oi: (oi || []).map((x) => [num(x.timestamp), num(x.sumOpenInterest)]),
      prem: [],   // премиум-индекс: заполняется отдельно, ручкой premiumIndexKlines
      ls: (ls || []).map((x) => [num(x.timestamp), num(x.longAccount) * 100]),
      funding: (fund || []).map((x) => [num(x.fundingTime), num(x.fundingRate)]),
      volTf: volTf || 1,
    };
  }

  /**
   * Сигналы на часовых свечах — тем же правилом, что ищет их лаборатория
   * (backtest/calibrate.py::find_signals). Числа берутся из схемы (поле detect),
   * здесь только их запасные значения на случай старого файла.
   *
   * ch считается ЗАКРЫТИЕ к ЗАКРЫТИЮ за pump_hours (у скринера бота оно
   * открытие→закрытие, но база лаборатории построена так, и график обязан
   * совпадать с ней, а не со скринером).
   *
   * @param h1 часовые свечи [t, o, h, l, c, оборотUSDT]
   * @param d  detect из схемы
   * @returns [{t, kind, ch}] — t это время ЗАКРЫТИЯ свечи, как в базе
   */
  function signalsOf(h1, d) {
    const o = d || {};
    const hours = +o.pump_hours || 12;
    const up = o.pump_ch == null ? 15 : +o.pump_ch;
    const down = o.dump_ch == null ? 15 : +o.dump_ch;
    const volH = +o.vol_hours || 12;
    const minVol = (o.min_vol_m == null ? 20 : +o.min_vol_m) * 1e6;
    const out = [];
    const last = { pump: -1e18, dump: -1e18 };
    for (let i = Math.max(hours, volH, 24); i < h1.length; i++) {
      const back = h1[i - hours][4];
      if (!back) continue;
      const ch = (h1[i][4] / back - 1) * 100;
      let vol = 0;
      for (let j = i - volH + 1; j <= i; j++) vol += h1[j][5] || 0;
      if (vol < minVol) continue;
      const t = h1[i][0] + H1;
      for (const [kind, ok] of [["pump", ch >= up], ["dump", ch <= -down]]) {
        if (ok && t - last[kind] >= 24 * H1) {
          out.push({ t, kind, ch: Math.round(ch * 10) / 10 });
          last[kind] = t;
        }
      }
    }
    return out;
  }

  // 📶 Оценка на КАЖДОЙ минуте хвоста. Часовая основа общая, меняется только последняя корзина:
  // так минутные точки получаются из тех же формул, что и часовые, без второй их копии.
  // Возвращает [{t, value, kind, parts}] по возрастанию времени.
  function tailScores(data, folded, sch, hours) {
    if (!folded || !folded.length) return [];
    const h1 = data.h1 || [], flow0 = data.flow || [];
    const cut = folded[0].row[0];
    const baseH = h1.filter((k) => k[0] < cut);
    const baseF = flow0.filter((k) => k[0] < cut);
    const doneH = [], doneF = [], out = [];
    let prev = null;
    for (const m of folded) {
      if (prev && m.row[0] !== prev.row[0]) { doneH.push(prev.row); doneF.push(prev.flow); }
      prev = m;
      data.h1 = baseH.concat(doneH, [m.row]);
      data.flow = baseF.concat(doneF, [m.flow]);
      const ref = data.h1.filter((k) => k[0] <= m.t - hours * H1);
      if (!ref.length) continue;
      // сторону выбираем так же, как бот: вверх ушло — памповый набор, вниз — дампный
      const kind = m.row[4] >= ref[ref.length - 1][4] ? "pump" : "dump";
      const set = ((sch || {}).scorers || {})[kind] || {};
      if (!Object.keys(set.s || {}).length) continue;
      const f = featsAt(data, m.t, (set.dir && +set.dir.win) || 4, kind);
      if (!f) continue;
      const got = scoreWith(set, f);
      out.push({ t: m.t, value: got.total, kind, parts: got.parts });
    }
    data.h1 = h1;
    data.flow = flow0;
    return out;
  }

  root.Frames = { featsAt, scoreWith, preStat, volGrowth, flowFeats, fromBinance, foldMinutes,
                  tailScores, swingFeats, fineSeries, trendFeats, halfHours, signalsOf, H1 };
})(typeof module !== "undefined" && module.exports ? module.exports : (globalThis.ChartFrames = {}));
