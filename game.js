// ルールエンジン（DOM非依存・状態はプレーンなオブジェクトでJSON保存可能）
// 進行は「タスクキュー」型のステートマシン:
//   tick(g)  … 先頭の自動タスクを1つ処理（1マス移動など）
//   act(g, pid, action) … 先頭の入力待ちタスクにプレイヤーの選択を渡す
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./map.js'));
  else root.MR = factory(root.MR_MAP);
})(typeof self !== 'undefined' ? self : this, function (MAP_MOD) {
  'use strict';

  const MAP = MAP_MOD.build();
  const NODES = MAP.nodes;
  const MARKS = ['spade', 'heart', 'diamond', 'club'];
  const MARK_SYMBOL = { spade: '♠', heart: '♥', diamond: '♦', club: '♣' };

  const CONFIG = {
    startCash: 2500,
    target: 8000,
    maxRounds: 40,
    diceMax: 6,
    tollRate: 0.15,
    tollMult: { 4: [0, 1.0, 1.8, 3.0, 5.0], 3: [0, 1.0, 2.2, 4.0] },
    investCoef: { 4: [0, 1.0, 2.5, 5.0, 10.0], 3: [0, 1.0, 3.0, 7.0] },
    stockRate: 0.1,
    maxShares: 99,
    dividendPerShare: 0.005,   // 買い物料 × 持株数 × 0.5%
    bigTrade: 10,              // この株数以上の売買で株価が動く
    sellDrop: 0.9,
    buyRise: 1.05,
    factorMin: 0.5,
    factorMax: 1.6,
    salaryBase: 300,
    salaryLevel: 150,
    salaryShopRate: 0.15,
    buyoutMult: 5,
    shopSellRate: 0.5,         // 清算時に銀行へ売るときの価格
    bingoBonusBase: 300,
    bingoBonusLevel: 100,
    maxProposals: 3,
    investOnBankPass: true,     // 銀行通過時にも増資できる
  };

  // 入力待ちタスクの種類
  const INPUT = new Set(['preRoll', 'branch', 'buyShop', 'invest', 'stockBuy', 'buyout', 'chance', 'casino', 'trade', 'liquidate']);

  // 仕様書のステート名との対応（UI表示用）
  const STATE_NAME = {
    turnStart: 'TURN_START', preRoll: 'PRE_ROLL_ACTION', move: 'MOVING_STEP', branch: 'BRANCH_SELECT',
    bankPass: 'PASS_BANK_EVENT', land: 'LAND_EVENT', buyShop: 'LAND_EVENT', invest: 'LAND_EVENT',
    stockBuy: 'LAND_EVENT', buyout: 'LAND_EVENT', chance: 'LAND_EVENT', casino: 'LAND_EVENT',
    trade: 'PRE_ROLL_ACTION', endCheck: 'BANKRUPTCY_CHECK', liquidate: 'LIQUIDATION_UI', victory: 'VICTORY_CHECK',
  };

  // ---------- 乱数（シード付き・状態に保存） ----------
  function rand(g) {
    let t = (g.seed = (g.seed + 0x6D2B79F5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const randInt = (g, n) => Math.floor(rand(g) * n);
  function shuffle(g, arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = randInt(g, i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  // ---------- 生成 ----------
  const PLAYER_COLORS = ['#e53935', '#1e88e5', '#43a047', '#f9a825'];

  function createGame(opts) {
    opts = opts || {};
    const cfg = Object.assign({}, CONFIG, opts.config || {});
    const seed = opts.seed !== undefined ? opts.seed : (Math.random() * 2 ** 31) | 0;
    const players = (opts.players || [{ name: 'あなた' }, { name: 'CPU1', cpu: true }, { name: 'CPU2', cpu: true }, { name: 'CPU3', cpu: true }])
      .map((p, i) => ({
        id: i,
        name: p.name || 'P' + (i + 1),
        cpu: !!p.cpu,
        color: PLAYER_COLORS[i],
        node: MAP.bankId,
        prev: null,
        cash: cfg.startCash,
        level: 1,
        marks: { spade: false, heart: false, diamond: false, club: false },
        stocks: MAP.areas.map(() => 0),
        bankrupt: false,
        visitedBank: false,
        proposals: 0,
      }));
    const shops = {};
    for (const n of NODES) {
      if (n.type === 'shop') shops[n.id] = { id: n.id, area: n.area, name: n.name, base: n.basePrice, invested: 0, owner: null };
    }
    const g = {
      version: 1,
      seed,
      cfg,
      players,
      shops,
      areas: MAP.areas.map(a => ({ id: a.id, name: a.name, color: a.color, shopIds: a.shopIds.slice(), factor: 1 })),
      turn: 0,
      round: 1,
      turnCount: 0,
      tasks: [{ k: 'turnStart' }],
      dice: null,
      remaining: 0,
      bingo: null,
      log: [],
      over: false,
      winner: null,
      endReason: null,
    };
    newBingo(g);
    log(g, `ゲーム開始！ 目標総資産 ${fmt(cfg.target)}（${cfg.maxRounds}ラウンドで打ち切り）`, 'sys');
    return g;
  }

  // ---------- 便利関数 ----------
  const fmt = n => Math.round(n).toLocaleString('ja-JP') + 'G';
  function log(g, msg, cls) {
    g.logSeq = (g.logSeq || 0) + 1;
    g.log.push({ n: g.logSeq, turn: g.turnCount, msg, cls: cls || '' });
    if (g.log.length > 400) g.log.splice(0, g.log.length - 400);
  }
  const cur = g => g.players[g.turn];
  const shopPrice = s => s.base + s.invested;
  const areaSize = (g, aid) => g.areas[aid].shopIds.length;

  function areaCount(g, aid, pid) {
    let n = 0;
    for (const sid of g.areas[aid].shopIds) if (g.shops[sid].owner === pid) n++;
    return n;
  }
  function multTable(table, size) {
    return table[size] || table[4];
  }
  function toll(g, sid) {
    const s = g.shops[sid];
    if (s.owner === null) return 0;
    const n = areaCount(g, s.area, s.owner);
    const m = multTable(g.cfg.tollMult, areaSize(g, s.area))[n];
    return Math.round(shopPrice(s) * g.cfg.tollRate * m);
  }
  function investCap(g, sid) {
    const s = g.shops[sid];
    if (s.owner === null) return 0;
    const n = areaCount(g, s.area, s.owner);
    return Math.round(s.base * multTable(g.cfg.investCoef, areaSize(g, s.area))[n]);
  }
  const investRoom = (g, sid) => Math.max(0, investCap(g, sid) - g.shops[sid].invested);
  function isMonopoly(g, aid, pid) {
    return areaCount(g, aid, pid) === areaSize(g, aid);
  }
  function stockPrice(g, aid) {
    const a = g.areas[aid];
    let sum = 0;
    for (const sid of a.shopIds) sum += shopPrice(g.shops[sid]);
    return Math.max(1, Math.round(sum / a.shopIds.length * g.cfg.stockRate * a.factor));
  }
  function ownedShops(g, pid) {
    return Object.values(g.shops).filter(s => s.owner === pid);
  }
  function shopTotal(g, pid) {
    return ownedShops(g, pid).reduce((t, s) => t + shopPrice(s), 0);
  }
  function stockTotal(g, pid) {
    const p = g.players[pid];
    return p.stocks.reduce((t, n, aid) => t + n * stockPrice(g, aid), 0);
  }
  function netWorth(g, pid) {
    const p = g.players[pid];
    return p.cash + shopTotal(g, pid) + stockTotal(g, pid);
  }
  function salary(g, pid) {
    const p = g.players[pid];
    return Math.round(g.cfg.salaryBase + p.level * g.cfg.salaryLevel + shopTotal(g, pid) * g.cfg.salaryShopRate);
  }
  const hasAllMarks = p => MARKS.every(m => p.marks[m]);
  function hasAssets(g, pid) {
    return g.players[pid].stocks.some(n => n > 0) || ownedShops(g, pid).length > 0;
  }
  function clampFactor(g, f) {
    return Math.min(g.cfg.factorMax, Math.max(g.cfg.factorMin, f));
  }
  function ranking(g) {
    return g.players.map(p => ({ id: p.id, worth: p.bankrupt ? -1 : netWorth(g, p.id) }))
      .sort((a, b) => b.worth - a.worth);
  }

  // 移動候補（直前のマスへは戻れない）
  function moveOptions(g, p) {
    const next = NODES[p.node].next;
    const opts = next.filter(id => id !== p.prev);
    return opts.length ? opts : next.slice();
  }

  // ---------- タスク処理 ----------
  function pending(g) {
    const t = g.tasks[0];
    return t && INPUT.has(t.k) ? t : null;
  }
  function stateName(g) {
    if (g.over) return 'GAME_OVER';
    const t = g.tasks[0];
    return t ? STATE_NAME[t.k] || t.k : 'TURN_START';
  }

  function tick(g) {
    if (g.over) return { k: 'over' };
    if (!g.tasks.length) g.tasks.push({ k: 'turnStart' });
    const t = g.tasks[0];
    if (INPUT.has(t.k)) return { k: 'wait', task: t };
    g.tasks.shift();
    AUTO[t.k](g, t);
    return { k: t.k };
  }

  const AUTO = {
    turnStart(g) {
      const p = cur(g);
      p.visitedBank = false;
      p.proposals = 0;
      g.dice = null;
      g.remaining = 0;
      g.tasks.unshift({ k: 'preRoll', pid: p.id });
    },

    move(g) {
      const p = cur(g);
      if (g.remaining <= 0) {
        g.tasks.unshift({ k: 'land' });
        return;
      }
      const opts = moveOptions(g, p);
      if (opts.length > 1) {
        g.tasks.unshift({ k: 'branch', pid: p.id, options: opts });
        return;
      }
      stepTo(g, p, opts[0]);
    },

    bankPass(g) {
      const p = cur(g);
      log(g, `${p.name} が銀行を通過`, 'bank');
      paySalary(g, p);
      if (g.cfg.investOnBankPass && ownedShops(g, p.id).some(s => investRoom(g, s.id) > 0)) g.tasks.unshift({ k: 'invest', pid: p.id });
      g.tasks.unshift({ k: 'stockBuy', pid: p.id, where: 'bank' });
    },

    land(g) {
      const p = cur(g);
      const node = NODES[p.node];
      switch (node.type) {
        case 'bank':
          log(g, `${p.name} が銀行に止まった`, 'bank');
          paySalary(g, p);
          p.prev = null; // 銀行に止まったら次は好きな方向へ
          if (ownedShops(g, p.id).some(s => investRoom(g, s.id) > 0)) g.tasks.unshift({ k: 'invest', pid: p.id });
          g.tasks.unshift({ k: 'stockBuy', pid: p.id, where: 'bank' });
          break;
        case 'shop':
          landShop(g, p, g.shops[node.id]);
          break;
        case 'mark':
          log(g, `${p.name} は ${MARK_SYMBOL[node.mark]} マスに止まった`);
          break;
        case 'chance':
          log(g, `${p.name} はチャンスマスに止まった！ カードを1枚めくる`, 'chance');
          g.tasks.unshift({ k: 'chance', pid: p.id });
          break;
        case 'casino':
          if (p.cash >= 100) g.tasks.unshift({ k: 'casino', pid: p.id });
          else log(g, `${p.name} はカジノに来たが所持金が足りない`);
          break;
        case 'exchange':
          log(g, `${p.name} は証券所に止まった`, 'bank');
          g.tasks.unshift({ k: 'stockBuy', pid: p.id, where: 'exchange' });
          break;
      }
    },

    endCheck(g) {
      const neg = g.players.find(p => !p.bankrupt && p.cash < 0);
      if (!neg) return;
      g.tasks.unshift({ k: 'endCheck' });
      if (!hasAssets(g, neg.id)) bankrupt(g, neg);
      else g.tasks.unshift({ k: 'liquidate', pid: neg.id });
    },

    victory(g) {
      const alive = g.players.filter(p => !p.bankrupt);
      if (alive.length <= 1) return endGame(g, alive[0] ? alive[0].id : ranking(g)[0].id, 'lastStanding');
      const p = cur(g);
      if (!p.bankrupt && p.visitedBank && netWorth(g, p.id) >= g.cfg.target) return endGame(g, p.id, 'target');
      nextTurn(g);
    },
  };

  function stepTo(g, p, to) {
    p.prev = p.node;
    p.node = to;
    g.remaining--;
    g.tasks.unshift({ k: 'move' });
    const node = NODES[to];
    if (node.type === 'mark' && !p.marks[node.mark]) {
      p.marks[node.mark] = true;
      log(g, `${p.name} が ${MARK_SYMBOL[node.mark]} マークを獲得`, 'mark');
    }
    if (node.type === 'bank') {
      p.visitedBank = true;
      if (g.remaining > 0) g.tasks.unshift({ k: 'bankPass' });
    }
  }

  function paySalary(g, p) {
    p.visitedBank = true;
    if (!hasAllMarks(p)) return;
    const amt = salary(g, p.id);
    p.cash += amt;
    p.level++;
    MARKS.forEach(m => { p.marks[m] = false; });
    log(g, `🎉 ${p.name} レベル${p.level}に昇格！ サラリー ${fmt(amt)} を受け取った`, 'salary');
  }

  function landShop(g, p, s) {
    const price = shopPrice(s);
    if (s.owner === null) {
      if (p.cash >= price) g.tasks.unshift({ k: 'buyShop', pid: p.id, shop: s.id });
      else log(g, `${p.name} は空き店「${s.name}」(${fmt(price)})を買う資金がない`);
      return;
    }
    if (s.owner === p.id) {
      log(g, `${p.name} は自分の店「${s.name}」に止まった`);
      if (p.cash > 0 && ownedShops(g, p.id).some(x => investRoom(g, x.id) > 0)) g.tasks.unshift({ k: 'invest', pid: p.id, focus: s.id });
      return;
    }
    const owner = g.players[s.owner];
    const amt = toll(g, s.id);
    p.cash -= amt;
    owner.cash += amt;
    log(g, `💸 ${p.name} → ${owner.name} 「${s.name}」で買い物料 ${fmt(amt)}`, 'toll');
    payDividends(g, s.area, amt, p.id);
    const cost = price * g.cfg.buyoutMult;
    if (p.cash >= cost && !isMonopoly(g, s.area, s.owner)) {
      g.tasks.unshift({ k: 'buyout', pid: p.id, shop: s.id, cost });
    }
  }

  function payDividends(g, aid, amt, payer) {
    const parts = [];
    for (const q of g.players) {
      if (q.bankrupt || q.id === payer || !q.stocks[aid]) continue;
      const d = Math.round(amt * q.stocks[aid] * g.cfg.dividendPerShare);
      if (d <= 0) continue;
      q.cash += d;
      parts.push(`${q.name} ${fmt(d)}`);
    }
    if (parts.length) log(g, `📈 ${g.areas[aid].name}の配当: ${parts.join(' / ')}`, 'div');
  }

  function bankrupt(g, p) {
    p.bankrupt = true;
    p.cash = 0;
    p.stocks = p.stocks.map(() => 0);
    for (const s of ownedShops(g, p.id)) s.owner = null;
    log(g, `💀 ${p.name} は破産した… 全店舗が空き店に戻る`, 'bankrupt');
  }

  function nextTurn(g) {
    const n = g.players.length;
    let i = g.turn;
    for (let k = 0; k < n; k++) {
      i = (i + 1) % n;
      if (i === 0) {
        g.round++;
        // 市場変動係数は時間とともに1.0へ戻る
        for (const a of g.areas) a.factor = a.factor + (1 - a.factor) * 0.25;
        if (g.round > g.cfg.maxRounds) return endGame(g, ranking(g)[0].id, 'rounds');
      }
      if (!g.players[i].bankrupt) break;
    }
    g.turn = i;
    g.turnCount++;
    g.tasks.push({ k: 'turnStart' });
  }

  function endGame(g, winner, reason) {
    g.over = true;
    g.winner = winner;
    g.endReason = reason;
    g.tasks = [];
    const w = g.players[winner];
    const why = { target: '目標総資産を達成して銀行に到着', rounds: '規定ラウンド終了時点で総資産トップ', lastStanding: '最後まで生き残った' }[reason];
    log(g, `🏆 ${w.name} の優勝！（${why}）`, 'win');
  }

  // ---------- 株の売買 ----------
  function buyStock(g, p, aid, count) {
    count = Math.floor(count);
    if (!(aid >= 0 && aid < g.areas.length)) return { error: 'エリアが不正です' };
    if (!(count >= 1)) return { error: '株数が不正です' };
    if (p.stocks[aid] + count > g.cfg.maxShares) return { error: `1エリア${g.cfg.maxShares}株までです` };
    const price = stockPrice(g, aid);
    const cost = price * count;
    if (cost > p.cash) return { error: '現金が足りません' };
    p.cash -= cost;
    p.stocks[aid] += count;
    let note = '';
    if (count >= g.cfg.bigTrade) {
      g.areas[aid].factor = clampFactor(g, g.areas[aid].factor * g.cfg.buyRise);
      note = `（大量買いで株価上昇 → ${fmt(stockPrice(g, aid))}）`;
    }
    log(g, `${p.name} が ${g.areas[aid].name}株 を ${count}株 購入 (${fmt(cost)})${note}`, 'stock');
    return { ok: true };
  }
  function sellStock(g, p, aid, count) {
    count = Math.floor(count);
    if (!(aid >= 0 && aid < g.areas.length)) return { error: 'エリアが不正です' };
    if (!(count >= 1) || count > p.stocks[aid]) return { error: '株数が不正です' };
    const gain = stockPrice(g, aid) * count;
    p.cash += gain;
    p.stocks[aid] -= count;
    let note = '';
    if (count >= g.cfg.bigTrade) {
      g.areas[aid].factor = clampFactor(g, g.areas[aid].factor * g.cfg.sellDrop);
      note = `（大量売りで株価下落 → ${fmt(stockPrice(g, aid))}）`;
    }
    log(g, `${p.name} が ${g.areas[aid].name}株 を ${count}株 売却 (+${fmt(gain)})${note}`, 'stock');
    return { ok: true };
  }

  // ---------- チャンスカード＆ビンゴ ----------
  const CARDS = {
    bonus:   { title: '臨時ボーナス', text: '300Gもらう' },
    raise:   { title: '昇給祝い', text: 'レベル×150Gもらう' },
    birthday:{ title: '誕生日', text: '全員から100Gずつもらう' },
    treat:   { title: '大盤振る舞い', text: '全員に80Gずつ払う' },
    tax:     { title: '固定資産税', text: '所有店舗の価格合計の5%を払う' },
    gift:    { title: '株券プレゼント', text: '一番株価の安いエリアの株を10株もらう' },
    boom:    { title: 'ブーム到来', text: 'ランダムなエリアの株価が20%上昇' },
    crash:   { title: '不況の波', text: 'ランダムなエリアの株価が15%下落' },
    warp:    { title: '銀行へワープ', text: '銀行へ移動する（止まった扱い）' },
    luckyMark: { title: '幸運のマーク', text: '足りないマークを1つ獲得' },
    subsidy: { title: '補助金', text: '自分の店1軒に無料で150G増資' },
  };
  const BINGO_LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];

  function newBingo(g) {
    const ids = shuffle(g, Object.keys(CARDS)).slice(0, 9);
    g.bingo = { slots: ids.map(card => ({ card, owner: null })), claimed: [] };
  }

  function applyCard(g, p, card) {
    const others = g.players.filter(q => !q.bankrupt && q.id !== p.id);
    switch (card) {
      case 'bonus': p.cash += 300; break;
      case 'raise': p.cash += 150 * p.level; break;
      case 'birthday': for (const q of others) { q.cash -= 100; p.cash += 100; } break;
      case 'treat': for (const q of others) { q.cash += 80; p.cash -= 80; } break;
      case 'tax': {
        const t = Math.round(shopTotal(g, p.id) * 0.05);
        p.cash -= t;
        log(g, `${p.name} は ${fmt(t)} を納税`);
        break;
      }
      case 'gift': {
        let best = 0;
        g.areas.forEach(a => { if (stockPrice(g, a.id) < stockPrice(g, best)) best = a.id; });
        const n = Math.min(10, g.cfg.maxShares - p.stocks[best]);
        if (n > 0) { p.stocks[best] += n; log(g, `${p.name} は ${g.areas[best].name}株 を${n}株もらった`); }
        else p.cash += 200;
        break;
      }
      case 'boom': case 'crash': {
        const a = g.areas[randInt(g, g.areas.length)];
        a.factor = clampFactor(g, a.factor * (card === 'boom' ? 1.2 : 0.85));
        log(g, `${a.name} の株価が ${fmt(stockPrice(g, a.id))} に${card === 'boom' ? '上昇' : '下落'}`);
        break;
      }
      case 'warp':
        p.prev = null;
        p.node = MAP.bankId;
        g.tasks.unshift({ k: 'land' });
        break;
      case 'luckyMark': {
        const m = MARKS.find(x => !p.marks[x]);
        if (m) { p.marks[m] = true; log(g, `${p.name} が ${MARK_SYMBOL[m]} マークを獲得`, 'mark'); }
        else p.cash += 200;
        break;
      }
      case 'subsidy': {
        const cands = ownedShops(g, p.id).filter(s => investRoom(g, s.id) > 0)
          .sort((a, b) => toll(g, b.id) - toll(g, a.id));
        if (cands.length) {
          const s = cands[0];
          const amt = Math.min(150, investRoom(g, s.id));
          s.invested += amt;
          log(g, `「${s.name}」が無料で ${fmt(amt)} 増資された`, 'invest');
        } else p.cash += 150;
        break;
      }
    }
  }

  function bingoCheck(g, p) {
    const sl = g.bingo.slots;
    for (let i = 0; i < BINGO_LINES.length; i++) {
      if (g.bingo.claimed.includes(i)) continue;
      if (BINGO_LINES[i].every(k => sl[k].owner === p.id)) {
        g.bingo.claimed.push(i);
        const bonus = g.cfg.bingoBonusBase + g.cfg.bingoBonusLevel * p.level;
        p.cash += bonus;
        log(g, `🎯 ${p.name} がビンゴ！ ボーナス ${fmt(bonus)}`, 'salary');
      }
    }
    if (sl.every(s => s.owner !== null)) {
      newBingo(g);
      log(g, 'チャンスカードが全部めくられたので、新しいカードに入れ替わった', 'sys');
    }
  }

  // ---------- 入力処理 ----------
  const HANDLERS = {
    preRoll(g, t, a, p) {
      if (a.type === 'roll') {
        g.tasks.shift();
        const d = 1 + randInt(g, g.cfg.diceMax);
        g.dice = d;
        g.remaining = d;
        log(g, `🎲 ${p.name} のサイコロ: ${d}`, 'dice');
        g.tasks.unshift({ k: 'move' });
        g.tasks.push({ k: 'endCheck' }, { k: 'victory' });
        return { ok: true };
      }
      if (a.type === 'sellStock') return sellStock(g, p, a.area, a.count);
      if (a.type === 'propose') return propose(g, p, a);
      return { error: '不明な行動です' };
    },

    branch(g, t, a, p) {
      if (!t.options.includes(a.node)) return { error: 'その方向には進めません' };
      g.tasks.shift();
      stepTo(g, p, a.node);
      return { ok: true };
    },

    buyShop(g, t, a, p) {
      const s = g.shops[t.shop];
      if (a.type === 'pass') { g.tasks.shift(); log(g, `${p.name} は「${s.name}」を買わなかった`); return { ok: true }; }
      if (a.type !== 'buy') return { error: '不明な行動です' };
      const price = shopPrice(s);
      if (s.owner !== null) return { error: 'すでに所有者がいます' };
      if (p.cash < price) return { error: '現金が足りません' };
      p.cash -= price;
      s.owner = p.id;
      g.tasks.shift();
      log(g, `🏠 ${p.name} が「${s.name}」(${g.areas[s.area].name})を ${fmt(price)} で購入`, 'buy');
      return { ok: true };
    },

    invest(g, t, a, p) {
      if (a.type === 'pass') { g.tasks.shift(); return { ok: true }; }
      if (a.type !== 'invest') return { error: '不明な行動です' };
      const s = g.shops[a.shop];
      const amt = Math.floor(a.amount);
      if (!s || s.owner !== p.id) return { error: '自分の店を選んでください' };
      if (!(amt >= 1)) return { error: '金額が不正です' };
      if (amt > investRoom(g, s.id)) return { error: `増資限度額を超えています（残り${fmt(investRoom(g, s.id))}）` };
      if (amt > p.cash) return { error: '現金が足りません' };
      const before = stockPrice(g, s.area);
      p.cash -= amt;
      s.invested += amt;
      const ar = g.areas[s.area];
      if (ar.factor < 1) ar.factor = Math.min(1, ar.factor + 0.05);
      g.tasks.shift();
      log(g, `💰 ${p.name} が「${s.name}」に ${fmt(amt)} 増資（店価格 ${fmt(shopPrice(s))}、${ar.name}株 ${fmt(before)}→${fmt(stockPrice(g, s.area))}）`, 'invest');
      return { ok: true };
    },

    stockBuy(g, t, a, p) {
      if (a.type === 'pass') { g.tasks.shift(); return { ok: true }; }
      if (a.type !== 'buyStock') return { error: '不明な行動です' };
      const r = buyStock(g, p, a.area, a.count);
      if (r.ok) g.tasks.shift();
      return r;
    },

    buyout(g, t, a, p) {
      const s = g.shops[t.shop];
      if (a.type === 'pass') { g.tasks.shift(); return { ok: true }; }
      if (a.type !== 'buyout') return { error: '不明な行動です' };
      if (s.owner === null || s.owner === p.id) return { error: '買収できません' };
      if (p.cash < t.cost) return { error: '現金が足りません' };
      const owner = g.players[s.owner];
      p.cash -= t.cost;
      owner.cash += t.cost;
      s.owner = p.id;
      g.tasks.shift();
      log(g, `⚡ ${p.name} が ${owner.name} の「${s.name}」を5倍買い！ (${fmt(t.cost)})`, 'buyout');
      return { ok: true };
    },

    chance(g, t, a, p) {
      const slot = g.bingo.slots[a.slot];
      if (a.type !== 'pick' || !slot || slot.owner !== null) return { error: 'そのカードは選べません' };
      g.tasks.shift();
      slot.owner = p.id;
      const c = CARDS[slot.card];
      g.lastCard = { card: slot.card, title: c.title, text: c.text, pid: p.id, slot: a.slot };
      log(g, `🃏 ${p.name}「${c.title}」… ${c.text}`, 'chance');
      applyCard(g, p, slot.card);
      bingoCheck(g, p);
      return { ok: true };
    },

    casino(g, t, a, p) {
      if (a.type === 'pass') { g.tasks.shift(); log(g, `${p.name} はカジノで遊ばなかった`); return { ok: true }; }
      if (a.type !== 'bet') return { error: '不明な行動です' };
      const amt = Math.floor(a.amount);
      if (![100, 200, 500].includes(amt)) return { error: '賭け金は100/200/500Gです' };
      if (amt > p.cash) return { error: '現金が足りません' };
      if (a.guess !== 'high' && a.guess !== 'low') return { error: 'ハイかローを選んでください' };
      g.tasks.shift();
      const d = 1 + randInt(g, 6);
      const win = a.guess === 'high' ? d >= 4 : d <= 3;
      p.cash += win ? amt : -amt;
      g.lastCasino = { pid: p.id, dice: d, guess: a.guess, amount: amt, win };
      log(g, `🎰 ${p.name} は${a.guess === 'high' ? 'ハイ(4-6)' : 'ロー(1-3)'}に${fmt(amt)}… 出目${d}で${win ? `勝ち！ +${fmt(amt)}` : `負け -${fmt(amt)}`}`, 'casino');
      return { ok: true };
    },

    trade(g, t, a, p) {
      const o = t.offer;
      const from = g.players[o.from];
      g.tasks.shift();
      if (a.type !== 'accept') {
        log(g, `🤝 ${p.name} は ${from.name} の交渉を断った`, 'trade');
        return { ok: true };
      }
      const err = validateOffer(g, from, o);
      if (err) { log(g, `交渉は成立しなかった（${err}）`, 'trade'); return { ok: true }; }
      for (const sid of o.give) g.shops[sid].owner = o.to;
      for (const sid of o.take) g.shops[sid].owner = o.from;
      from.cash -= o.cash;
      p.cash += o.cash;
      log(g, `🤝 交渉成立！ ${describeOffer(g, o)}`, 'trade');
      return { ok: true };
    },

    liquidate(g, t, a, p) {
      let r;
      if (a.type === 'sellStock') r = sellStock(g, p, a.area, a.count);
      else if (a.type === 'sellShop') {
        const s = g.shops[a.shop];
        if (!s || s.owner !== p.id) return { error: '自分の店を選んでください' };
        const gain = Math.round(shopPrice(s) * g.cfg.shopSellRate);
        p.cash += gain;
        s.owner = null;
        log(g, `${p.name} が「${s.name}」を銀行に ${fmt(gain)} で売却（空き店に）`, 'sell');
        r = { ok: true };
      } else return { error: '不明な行動です' };
      if (r.ok && (p.cash >= 0 || !hasAssets(g, p.id))) g.tasks.shift(); // endCheckが再判定する
      return r;
    },
  };

  function validateOffer(g, from, o) {
    const to = g.players[o.to];
    if (!to || to.bankrupt || to.id === from.id) return '相手が不正です';
    if (!o.give.length && !o.take.length) return '店舗を1つ以上含めてください';
    if (o.give.some(sid => !g.shops[sid] || g.shops[sid].owner !== from.id)) return '渡す店が自分の物ではありません';
    if (o.take.some(sid => !g.shops[sid] || g.shops[sid].owner !== to.id)) return 'もらう店が相手の物ではありません';
    if (o.cash > 0 && from.cash < o.cash) return '現金が足りません';
    if (o.cash < 0 && to.cash < -o.cash) return '相手の現金が足りません';
    return null;
  }
  function describeOffer(g, o) {
    const from = g.players[o.from], to = g.players[o.to];
    const names = ids => ids.map(id => `「${g.shops[id].name}」`).join('');
    const parts = [];
    if (o.give.length) parts.push(`${from.name}→${to.name}: ${names(o.give)}`);
    if (o.take.length) parts.push(`${to.name}→${from.name}: ${names(o.take)}`);
    if (o.cash > 0) parts.push(`${from.name}が${fmt(o.cash)}支払い`);
    if (o.cash < 0) parts.push(`${to.name}が${fmt(-o.cash)}支払い`);
    return parts.join(' / ');
  }
  function propose(g, p, a) {
    if (p.proposals >= g.cfg.maxProposals) return { error: `交渉は1ターン${g.cfg.maxProposals}回までです` };
    const o = { from: p.id, to: a.to, give: (a.give || []).map(Number), take: (a.take || []).map(Number), cash: Math.round(a.cash || 0) };
    const err = validateOffer(g, p, o);
    if (err) return { error: err };
    p.proposals++;
    log(g, `🤝 ${p.name} → ${g.players[o.to].name} に交渉: ${describeOffer(g, o)}`, 'trade');
    g.tasks.unshift({ k: 'trade', pid: o.to, offer: o });
    return { ok: true };
  }

  function act(g, pid, a) {
    if (g.over) return { error: 'ゲームは終了しています' };
    const t = pending(g);
    if (!t) return { error: '入力待ちではありません' };
    if (t.pid !== pid) return { error: '手番ではありません' };
    if (!a || !a.type) return { error: '行動が不正です' };
    return HANDLERS[t.k](g, t, a, g.players[pid]);
  }

  // 次の入力待ち（またはゲーム終了）まで自動タスクを進める
  function runUntilInput(g, limit) {
    let n = 0;
    while (!g.over && !pending(g) && n < (limit || 10000)) { tick(g); n++; }
    return pending(g);
  }

  return {
    MAP, NODES, MARKS, MARK_SYMBOL, CONFIG, CARDS, BINGO_LINES,
    createGame, tick, act, pending, runUntilInput, stateName,
    shopPrice, toll, investCap, investRoom, areaCount, isMonopoly, stockPrice,
    ownedShops, shopTotal, stockTotal, netWorth, salary, hasAllMarks, hasAssets,
    moveOptions, ranking, validateOffer, describeOffer, fmt, rand,
  };
});
