// CPUプレイヤーの思考ルーチン（ルールベース）
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./game.js'));
  else root.MR_AI = factory(root.MR);
})(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';

  const NODES = E.NODES;

  // 手元に残しておきたい現金（盤上で一番高い他人の買い物料をもとに決める）
  function reserve(g, p) {
    let maxToll = 0;
    for (const s of Object.values(g.shops)) {
      if (s.owner !== null && s.owner !== p.id) maxToll = Math.max(maxToll, E.toll(g, s.id));
    }
    return Math.min(2500, Math.max(150, Math.round(maxToll * 0.45)));
  }

  // 店の戦略的価値（エリア内の自分の所有数が多いほど高い）
  function shopValue(g, sid, pid) {
    const s = g.shops[sid];
    const n = E.areaCount(g, s.area, pid);
    return E.shopPrice(s) * (1 + 0.5 * n);
  }

  // ---------- 移動先の評価 ----------
  // 直前マスに戻らない最短距離（目標マス群まで）
  function distTo(fromNode, prevNode, isTarget) {
    const seen = new Set([fromNode + ':' + prevNode]);
    let frontier = [[fromNode, prevNode]];
    for (let d = 0; d < 60; d++) {
      const nextF = [];
      for (const [n, pr] of frontier) {
        if (isTarget(n)) return d;
        const nx = NODES[n].next.filter(x => x !== pr);
        for (const m of nx) {
          const key = m + ':' + n;
          if (!seen.has(key)) { seen.add(key); nextF.push([m, n]); }
        }
      }
      frontier = nextF;
    }
    return 60;
  }

  function landingScore(g, p, nodeId, cash) {
    const n = NODES[nodeId];
    if (n.type === 'shop') {
      const s = g.shops[nodeId];
      if (s.owner === null) return cash >= E.shopPrice(s) ? 80 + E.shopPrice(s) * 0.2 : 0;
      if (s.owner === p.id) return 60;
      return -E.toll(g, nodeId) * (E.toll(g, nodeId) > cash ? 3 : 1);
    }
    if (n.type === 'bank') return 120;
    if (n.type === 'chance') return 50;
    if (n.type === 'exchange') return 40;
    return 10;
  }

  // 分岐でどちらに進むか：残り歩数で到達できる停止マスを全探索して評価
  function chooseBranch(g, p, options) {
    const marks = Object.assign({}, p.marks);
    let best = null;
    for (const opt of options) {
      const score = explore(g, p, opt, p.node, g.remaining - 1, marks, 0);
      const jitter = E.rand(g) * 15;
      if (!best || score + jitter > best.score) best = { node: opt, score: score + jitter };
    }
    return best.node;
  }

  function explore(g, p, node, prev, remaining, marks, gained) {
    const n = NODES[node];
    let m = marks, gain = gained;
    if (n.type === 'mark' && !marks[n.mark]) { m = Object.assign({}, marks, { [n.mark]: true }); gain += 150; }
    if (n.type === 'bank' && E.MARKS.every(k => m[k])) { m = { spade: false, heart: false, diamond: false, club: false }; gain += 400; }
    if (remaining <= 0) {
      const need = E.MARKS.filter(k => !m[k]);
      const target = need.length
        ? id => NODES[id].type === 'mark' && need.includes(NODES[id].mark)
        : id => NODES[id].type === 'bank';
      const d = distTo(node, prev, target);
      return gain + landingScore(g, p, node, p.cash) - d * 12;
    }
    const opts = n.next.filter(x => x !== prev);
    let best = -Infinity;
    for (const o of opts) best = Math.max(best, explore(g, p, o, node, remaining - 1, m, gain));
    return best;
  }

  // ---------- 各判断 ----------
  function choosePreRoll(g, p) {
    // 独占まであと1軒のエリアがあれば交渉を持ちかける
    if (p.proposals === 0 && E.rand(g) < 0.35) {
      const offer = findTrade(g, p);
      if (offer) return offer;
    }
    return { type: 'roll' };
  }

  function findTrade(g, p) {
    const res = reserve(g, p);
    for (const a of g.areas) {
      const mine = E.areaCount(g, a.id, p.id);
      if (mine !== a.shopIds.length - 1) continue;
      const missing = a.shopIds.find(sid => g.shops[sid].owner !== p.id);
      const s = g.shops[missing];
      if (s.owner === null) continue;
      const owner = g.players[s.owner];
      if (owner.bankrupt) continue;
      const price = Math.round(E.shopPrice(s) * (2.5 + E.rand(g) * 1.0) / 10) * 10;
      if (p.cash - price < res) continue;
      return { type: 'propose', to: owner.id, give: [], take: [missing], cash: price };
    }
    return null;
  }

  function evaluateTrade(g, p, o) {
    // p = 受け手。自分が得る価値 − 失う価値
    let gain = o.cash; // 受け手は o.cash を受け取る（負なら支払う）
    const from = o.from;
    for (const sid of o.give) gain += shopValue(g, sid, p.id) + E.shopPrice(g.shops[sid]) * 0.3;
    for (const sid of o.take) {
      const s = g.shops[sid];
      let v = shopValue(g, sid, p.id) * 1.2;
      // 相手が独占を完成させるなら大きく嫌がる
      const after = E.areaCount(g, s.area, from) + 1;
      if (after === g.areas[s.area].shopIds.length) v *= 1.6;
      gain -= v;
    }
    if (o.cash < 0 && p.cash + o.cash < reserve(g, p)) return false;
    return gain > 0;
  }

  function chooseBuyShop(g, p, sid) {
    const s = g.shops[sid];
    const price = E.shopPrice(s);
    const res = reserve(g, p);
    const n = E.areaCount(g, s.area, p.id);
    const slack = n > 0 ? 0.3 : 0.6; // 同エリアに店があるなら積極的に
    return p.cash - price >= res * slack ? { type: 'buy' } : { type: 'pass' };
  }

  function chooseInvest(g, p) {
    const budget = p.cash - reserve(g, p);
    if (budget < 50) return { type: 'pass' };
    let best = null;
    for (const s of E.ownedShops(g, p.id)) {
      const room = E.investRoom(g, s.id);
      if (room <= 0) continue;
      const n = E.areaCount(g, s.area, p.id);
      const score = n * 100 + p.stocks[s.area] * 3 + E.toll(g, s.id) * 0.1 + E.rand(g) * 10;
      if (!best || score > best.score) best = { s, room, score };
    }
    if (!best) return { type: 'pass' };
    const amount = Math.floor(Math.min(best.room, budget) / 10) * 10;
    if (amount < 10) return { type: 'pass' };
    return { type: 'invest', shop: best.s.id, amount };
  }

  function chooseStockBuy(g, p) {
    const budget = (p.cash - reserve(g, p)) * 0.45;
    if (budget < 30) return { type: 'pass' };
    let best = null;
    for (const a of g.areas) {
      const price = E.stockPrice(g, a.id);
      const room = g.cfg.maxShares - p.stocks[a.id];
      if (room <= 0 || price > budget) continue;
      const n = E.areaCount(g, a.id, p.id);
      const growth = a.shopIds.reduce((t, sid) => t + E.investRoom(g, sid), 0) > 0 ? 1 : 0.5;
      const score = (n * n * 40 + 10) * growth + (1 - a.factor) * 80 + E.rand(g) * 20;
      if (!best || score > best.score) best = { a, price, room, score };
    }
    if (!best) return { type: 'pass' };
    const count = Math.min(best.room, Math.floor(budget / best.price));
    if (count < 1) return { type: 'pass' };
    return { type: 'buyStock', area: best.a.id, count };
  }

  function chooseBuyout(g, p, t) {
    const s = g.shops[t.shop];
    const after = E.areaCount(g, s.area, p.id) + 1;
    if (after < 2) return { type: 'pass' };
    const ok = p.cash - t.cost >= reserve(g, p) * 1.2;
    return ok ? { type: 'buyout' } : { type: 'pass' };
  }

  function chooseChance(g, p) {
    const sl = g.bingo.slots;
    let best = null;
    sl.forEach((slot, i) => {
      if (slot.owner !== null) return;
      let score = E.rand(g);
      for (const line of E.BINGO_LINES) {
        if (!line.includes(i)) continue;
        if (line.some(k => sl[k].owner !== null && sl[k].owner !== p.id)) continue;
        score += 1 + line.filter(k => sl[k].owner === p.id).length * 3;
      }
      if (!best || score > best.score) best = { i, score };
    });
    return { type: 'pick', slot: best.i };
  }

  function chooseCasino(g, p) {
    const spare = p.cash - reserve(g, p);
    if (spare < 400 || E.rand(g) < 0.4) return { type: 'pass' };
    const amount = spare > 2000 ? 500 : spare > 800 ? 200 : 100;
    return { type: 'bet', amount, guess: E.rand(g) < 0.5 ? 'high' : 'low' };
  }

  function chooseLiquidate(g, p) {
    const need = -p.cash;
    // 1. 自分の店がないエリアの株から売る → 2. それ以外の株 → 3. 戦略価値の低い店
    const stockAreas = g.areas.filter(a => p.stocks[a.id] > 0)
      .sort((a, b) => E.areaCount(g, a.id, p.id) - E.areaCount(g, b.id, p.id));
    if (stockAreas.length) {
      const a = stockAreas[0];
      const price = E.stockPrice(g, a.id);
      const count = Math.min(p.stocks[a.id], Math.ceil(need / price));
      return { type: 'sellStock', area: a.id, count };
    }
    const shops = E.ownedShops(g, p.id)
      .sort((a, b) => shopValue(g, a.id, p.id) - shopValue(g, b.id, p.id));
    const enough = shops.find(s => E.shopPrice(s) * g.cfg.shopSellRate >= need);
    return { type: 'sellShop', shop: (enough || shops[0]).id };
  }

  function decide(g) {
    const t = E.pending(g);
    if (!t) return null;
    const p = g.players[t.pid];
    switch (t.k) {
      case 'preRoll': return choosePreRoll(g, p);
      case 'branch': return { type: 'branch', node: chooseBranch(g, p, t.options) };
      case 'buyShop': return chooseBuyShop(g, p, t.shop);
      case 'invest': return chooseInvest(g, p);
      case 'stockBuy': return chooseStockBuy(g, p);
      case 'buyout': return chooseBuyout(g, p, t);
      case 'chance': return chooseChance(g, p);
      case 'casino': return chooseCasino(g, p);
      case 'trade': return { type: evaluateTrade(g, p, t.offer) ? 'accept' : 'reject' };
      case 'liquidate': return chooseLiquidate(g, p);
    }
    return null;
  }

  return { decide, reserve, evaluateTrade };
});
