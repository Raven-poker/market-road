// ルールエンジンの検証 + CPU同士の大量対戦シミュレーション (node test.js)
const assert = require('assert');
const E = require('./game.js');
const AI = require('./ai.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error('  ✗ ' + name + '\n    ' + (e.stack || e)); process.exitCode = 1; }
}

console.log('マップ');
test('45マス・8エリア・32店舗・行き止まりなし', () => {
  const M = E.MAP;
  assert.strictEqual(M.nodes.length, 45);
  assert.strictEqual(M.areas.length, 8);
  assert.strictEqual(M.nodes.filter(n => n.type === 'shop').length, 32);
  M.areas.forEach(a => assert.strictEqual(a.shopIds.length, 4));
  M.nodes.forEach(n => assert.ok(n.next.length >= 2));
  assert.strictEqual(M.nodes[M.bankId].next.length, 4);
  assert.deepStrictEqual(M.nodes.filter(n => n.type === 'mark').map(n => n.mark).sort(), ['club', 'diamond', 'heart', 'spade']);
});
test('グラフは連結', () => {
  const seen = new Set([E.MAP.bankId]);
  const q = [E.MAP.bankId];
  while (q.length) for (const m of E.NODES[q.shift()].next) if (!seen.has(m)) { seen.add(m); q.push(m); }
  assert.strictEqual(seen.size, 45);
});

console.log('計算式');
function freshGame() {
  return E.createGame({ seed: 1, players: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }] });
}
test('買い物料はエリア所有数で倍率が上がる', () => {
  const g = freshGame();
  const a = g.areas[1];
  const [s0, s1, s2, s3] = a.shopIds.map(id => g.shops[id]);
  s0.owner = 0;
  const p = E.shopPrice(s0);
  assert.strictEqual(E.toll(g, s0.id), Math.round(p * 0.15 * 1.0));
  s1.owner = 0;
  assert.strictEqual(E.toll(g, s0.id), Math.round(p * 0.15 * 1.8));
  s2.owner = 0;
  assert.strictEqual(E.toll(g, s0.id), Math.round(p * 0.15 * 3.0));
  s3.owner = 0;
  assert.strictEqual(E.toll(g, s0.id), Math.round(p * 0.15 * 5.0));
  assert.ok(E.isMonopoly(g, 1, 0));
});
test('増資限度額は所有数係数で決まる', () => {
  const g = freshGame();
  const ids = g.areas[2].shopIds;
  const s = g.shops[ids[0]];
  s.owner = 1;
  assert.strictEqual(E.investCap(g, s.id), s.base);
  g.shops[ids[1]].owner = 1;
  assert.strictEqual(E.investCap(g, s.id), Math.round(s.base * 2.5));
  g.shops[ids[2]].owner = 1; g.shops[ids[3]].owner = 1;
  assert.strictEqual(E.investCap(g, s.id), s.base * 10);
});
test('株価 = 平均店価格 × 0.1 × 市場係数、増資で上がる', () => {
  const g = freshGame();
  const a = g.areas[3];
  const avg = a.shopIds.reduce((t, id) => t + g.shops[id].base, 0) / 4;
  assert.strictEqual(E.stockPrice(g, 3), Math.round(avg * 0.1));
  const before = E.stockPrice(g, 3);
  g.shops[a.shopIds[0]].invested = 800;
  assert.ok(E.stockPrice(g, 3) > before);
});
test('サラリー = 300 + レベル×150 + 店価格合計×0.15', () => {
  const g = freshGame();
  const s = g.shops[g.areas[0].shopIds[0]];
  s.owner = 0;
  assert.strictEqual(E.salary(g, 0), 300 + 150 + Math.round(E.shopPrice(s) * 0.15));
});
test('総資産 = 現金 + 店 + 株', () => {
  const g = freshGame();
  const s = g.shops[g.areas[0].shopIds[0]];
  s.owner = 0;
  g.players[0].stocks[0] = 10;
  assert.strictEqual(E.netWorth(g, 0), 2500 + E.shopPrice(s) + 10 * E.stockPrice(g, 0));
});

console.log('ステートマシン');
test('開始直後はダイス前行動の入力待ち', () => {
  const g = freshGame();
  const t = E.runUntilInput(g);
  assert.strictEqual(t.k, 'preRoll');
  assert.strictEqual(E.stateName(g), 'PRE_ROLL_ACTION');
});
test('銀行スタートは4方向から選べ、直前マスには戻れない', () => {
  const g = freshGame();
  E.runUntilInput(g);
  E.act(g, 0, { type: 'roll' });
  const t = E.runUntilInput(g);
  assert.strictEqual(t.k, 'branch');
  assert.strictEqual(t.options.length, 4);
  const p = g.players[0];
  E.act(g, 0, { type: 'branch', node: t.options[0] });
  // 移動後、直前マス(銀行)は候補に含まれない
  if (g.remaining > 0) assert.ok(!E.moveOptions(g, p).includes(E.MAP.bankId));
});
test('他人の店に止まると買い物料を払い、株主に配当が出る', () => {
  const g = freshGame();
  const sid = g.areas[0].shopIds[0];
  g.shops[sid].owner = 1;
  g.players[2].stocks[0] = 20;
  const p = g.players[0];
  p.node = sid; p.prev = E.MAP.bankId;
  g.tasks = [{ k: 'land' }, { k: 'endCheck' }, { k: 'victory' }];
  const fee = E.toll(g, sid);
  E.tick(g);
  assert.strictEqual(p.cash, 2500 - fee);
  assert.strictEqual(g.players[1].cash, 2500 + fee);
  assert.strictEqual(g.players[2].cash, 2500 + Math.round(fee * 20 * 0.005));
  // 5倍買いの確認が出る
  assert.strictEqual(E.pending(g).k, 'buyout');
});
test('独占エリアの店は5倍買いできない', () => {
  const g = freshGame();
  g.areas[0].shopIds.forEach(id => { g.shops[id].owner = 1; });
  const p = g.players[0];
  p.node = g.areas[0].shopIds[0]; p.cash = 100000;
  g.tasks = [{ k: 'land' }, { k: 'endCheck' }, { k: 'victory' }];
  E.tick(g);
  assert.strictEqual(g.tasks[0].k, 'endCheck');
});
test('4マークで銀行通過するとサラリーとレベルアップ、株購入UIへ', () => {
  const g = freshGame();
  const p = g.players[0];
  E.MARKS.forEach(m => { p.marks[m] = true; });
  p.node = E.NODES[E.MAP.bankId].next[0]; p.prev = null;
  g.tasks = [{ k: 'move' }, { k: 'endCheck' }, { k: 'victory' }];
  g.remaining = 3;
  // 銀行方向へ一歩
  const opts = E.moveOptions(g, p);
  if (opts.length > 1) { E.tick(g); E.act(g, 0, { type: 'branch', node: E.MAP.bankId }); }
  else E.tick(g);
  if (p.node !== E.MAP.bankId) { p.node = E.MAP.bankId; }
  E.tick(g); // bankPass
  assert.strictEqual(p.level, 2);
  assert.ok(p.cash > 2500);
  assert.ok(!p.marks.spade);
  assert.strictEqual(E.pending(g).k, 'stockBuy');
});
test('10株以上売ると株価が下がる', () => {
  const g = freshGame();
  const p = g.players[0];
  p.stocks[4] = 30;
  E.runUntilInput(g);
  const before = E.stockPrice(g, 4);
  const r = E.act(g, 0, { type: 'sellStock', area: 4, count: 10 });
  assert.ok(r.ok);
  assert.ok(E.stockPrice(g, 4) < before);
  assert.strictEqual(E.pending(g).k, 'preRoll'); // ダイス前行動に留まる
});
test('現金がマイナスになると清算、資産がなければ破産し店は空き店に', () => {
  const g = freshGame();
  const p = g.players[0];
  const sid = g.areas[1].shopIds[0];
  g.shops[sid].owner = 0;
  p.cash = -500;
  g.tasks = [{ k: 'endCheck' }, { k: 'victory' }];
  E.runUntilInput(g);
  assert.strictEqual(E.pending(g).k, 'liquidate');
  E.act(g, 0, { type: 'sellShop', shop: sid });
  E.runUntilInput(g);
  assert.ok(p.bankrupt);
  assert.strictEqual(g.shops[sid].owner, null);
});
test('交渉: 提案→相手が承諾で店と現金が移る', () => {
  const g = freshGame();
  const sid = g.areas[2].shopIds[0];
  g.shops[sid].owner = 1;
  E.runUntilInput(g);
  let r = E.act(g, 0, { type: 'propose', to: 1, give: [], take: [sid], cash: 700 });
  assert.ok(r.ok, r.error);
  assert.strictEqual(E.pending(g).k, 'trade');
  assert.strictEqual(E.pending(g).pid, 1);
  r = E.act(g, 1, { type: 'accept' });
  assert.ok(r.ok);
  assert.strictEqual(g.shops[sid].owner, 0);
  assert.strictEqual(g.players[0].cash, 1800);
  assert.strictEqual(g.players[1].cash, 3200);
  assert.strictEqual(E.pending(g).k, 'preRoll');
});
test('チャンスでビンゴの列が揃うとボーナス', () => {
  const g = freshGame();
  const p = g.players[0];
  g.bingo.slots.forEach((s, i) => { s.card = 'bonus'; if (i === 0 || i === 1) s.owner = 0; });
  g.tasks = [{ k: 'chance', pid: 0 }, { k: 'endCheck' }, { k: 'victory' }];
  E.act(g, 0, { type: 'pick', slot: 2 });
  assert.strictEqual(p.cash, 2500 + 300 + 300 + 100 * p.level);
});
test('目標総資産＋銀行到着で優勝', () => {
  const g = freshGame();
  const p = g.players[0];
  p.cash = 20000; p.visitedBank = true;
  g.tasks = [{ k: 'victory' }];
  E.tick(g);
  assert.ok(g.over);
  assert.strictEqual(g.winner, 0);
});
test('状態はJSONで保存・復元できる', () => {
  const g = freshGame();
  E.runUntilInput(g);
  E.act(g, 0, { type: 'roll' });
  const g2 = JSON.parse(JSON.stringify(g));
  E.runUntilInput(g); E.runUntilInput(g2);
  assert.deepStrictEqual(g, g2);
});

console.log('CPU同士の対戦シミュレーション');
function simulate(seed, opts) {
  const g = E.createGame(Object.assign({ seed, players: [0, 1, 2, 3].map(i => ({ name: 'CPU' + i, cpu: true })) }, opts || {}));
  let steps = 0;
  while (!g.over && steps < 200000) {
    const t = E.runUntilInput(g, 1000);
    if (g.over) break;
    if (!t) throw new Error('進行が止まった');
    const a = AI.decide(g);
    const r = E.act(g, t.pid, a);
    if (r.error) throw new Error(`seed ${seed}: CPUの不正な行動 ${t.k} ${JSON.stringify(a)} → ${r.error}`);
    steps++;
    // 不変条件
    for (const p of g.players) {
      assert.ok(Number.isFinite(p.cash), 'cash NaN');
      p.stocks.forEach(n => assert.ok(n >= 0 && n <= 99, 'stocks range'));
      if (p.bankrupt) assert.strictEqual(E.ownedShops(g, p.id).length, 0);
    }
    for (const s of Object.values(g.shops)) assert.ok(s.invested <= Math.max(s.invested, 0) && s.invested >= 0);
  }
  if (!g.over) throw new Error('終わらない: seed ' + seed);
  return g;
}
test('200戦が最後まで進行し、不正な行動がない', () => {
  const reasons = {}, rounds = [], wins = [0, 0, 0, 0];
  let bankrupts = 0, trades = 0, buyouts = 0, bingos = 0;
  for (let s = 1; s <= 200; s++) {
    const g = simulate(s);
    reasons[g.endReason] = (reasons[g.endReason] || 0) + 1;
    rounds.push(g.round);
    wins[g.winner]++;
    bankrupts += g.players.filter(p => p.bankrupt).length;
    trades += g.log.filter(l => l.msg.includes('交渉成立')).length;
    buyouts += g.log.filter(l => l.cls === 'buyout').length;
    bingos += g.log.filter(l => l.msg.includes('ビンゴ！')).length;
  }
  rounds.sort((a, b) => a - b);
  console.log(`    終了理由: ${JSON.stringify(reasons)} / ラウンド数 中央値${rounds[100]} (最小${rounds[0]}〜最大${rounds[199]})`);
  console.log(`    席順別の勝利数: ${wins.join(', ')} / 破産 ${bankrupts}人 / 交渉成立 ${trades} / 5倍買い ${buyouts} / ビンゴ ${bingos}`);
});

console.log(`\n${passed} 件成功${process.exitCode ? '（失敗あり）' : ''}`);
