// 描画と進行制御（ブラウザ専用）
(function () {
  'use strict';
  const E = window.MR;
  const AI = window.MR_AI;
  const NODES = E.NODES;
  const CELL = 80, PAD = 4, W = CELL - PAD * 2;
  const SAVE_KEY = 'market-road-save-v1';
  const SPEEDS = {
    slow:   { think: 1100, move: 330, dice: 900, event: 700 },
    normal: { think: 650,  move: 190, dice: 600, event: 420 },
    fast:   { think: 250,  move: 80,  dice: 250, event: 150 },
    turbo:  { think: 20,   move: 10,  dice: 20,  event: 10 },
  };
  const TOAST_CLS = new Set(['toll', 'salary', 'buyout', 'trade', 'bankrupt', 'win', 'chance', 'casino', 'buy']);
  const DICE = ['', '⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
  const SYM = { spade: '♠', heart: '♥', diamond: '♦', club: '♣' };

  const $ = s => document.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = E.fmt;
  const num = n => Math.round(n).toLocaleString('ja-JP');

  let g = null;
  let timer = null;
  let speed = localStorage.getItem('mr-speed') || 'normal';
  const ui = { mode: 'main', panelKey: null, info: null, lastLog: 0, diceAnim: false };
  const SP = () => SPEEDS[speed] || SPEEDS.normal;

  // ---------- 色ユーティリティ ----------
  function tint(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255, gg = (n >> 8) & 255, b = n & 255;
    const mix = c => Math.round(c * a + 255 * (1 - a));
    return `rgb(${mix(r)},${mix(gg)},${mix(b)})`;
  }

  // ---------- 盤面 ----------
  function roadsSVG() {
    let s = '';
    const done = new Set();
    for (const n of NODES) for (const m of n.next) {
      const key = Math.min(n.id, m) + '-' + Math.max(n.id, m);
      if (done.has(key)) continue;
      done.add(key);
      const b = NODES[m];
      s += `<line x1="${n.x * CELL + CELL / 2}" y1="${n.y * CELL + CELL / 2}" x2="${b.x * CELL + CELL / 2}" y2="${b.y * CELL + CELL / 2}" />`;
    }
    return `<rect x="0" y="0" width="720" height="720" rx="22" fill="#cfe3c2"/>
      <g stroke="#d8c7a4" stroke-width="30" stroke-linecap="round">${s}</g>`;
  }

  function tileSVG(n, t) {
    let body = '';
    let cls = 'node';
    if (ui.info === n.id) cls += ' selected';
    const isChoice = t && t.k === 'branch' && !g.players[t.pid].cpu && t.options.includes(n.id);
    if (isChoice) cls += ' choice';
    const hlA = highlightArea();
    if (hlA !== null) cls += n.type === 'shop' && g.shops[n.id].area === hlA ? ' area-hl' : ' dim';
    if (n.type === 'shop') {
      const s = g.shops[n.id];
      const a = g.areas[s.area];
      const owner = s.owner !== null ? g.players[s.owner] : null;
      const price = E.shopPrice(s);
      const fill = owner ? tint(owner.color, 0.2) : '#fffdf8';
      const mono = owner && E.isMonopoly(g, s.area, s.owner);
      const nameAttr = s.name.length > 5 ? ` textLength="66" lengthAdjust="spacingAndGlyphs"` : '';
      body = `<rect class="tile" width="${W}" height="${W}" rx="8" fill="${fill}" stroke="${owner ? owner.color : '#c9bba2'}" stroke-width="${owner ? 4 : 1.5}"/>
        <path d="M0 8a8 8 0 0 1 8-8h${W - 16}a8 8 0 0 1 8 8v9H0z" fill="${a.color}"/>
        <text class="t-name" x="${W / 2}" y="12.5"${nameAttr}>${esc(s.name)}</text>
        <text class="t-price" x="${W / 2}" y="40">${num(price)}</text>
        <text class="t-toll" x="${W / 2}" y="60" fill="${owner ? owner.color : '#9a8f80'}">${owner ? '料 ' + num(E.toll(g, n.id)) : '空き店'}</text>
        ${mono ? `<text x="${W - 9}" y="31" font-size="12" text-anchor="middle">👑</text>` : ''}
        ${s.invested > 0 ? `<text x="9" y="31" font-size="10" text-anchor="middle" fill="#2e8b57" font-weight="900">▲</text>` : ''}`;
    } else {
      const deco = {
        bank:     { fill: '#f7d06b', stroke: '#c99a1d', big: '🏦', bigSize: 28, label: '銀行', lc: '#5b4300' },
        chance:   { fill: '#ece1fa', stroke: '#9b7fc9', big: '?', bigSize: 32, label: 'チャンス', lc: '#6c4aa1', bc: '#7b55b5' },
        casino:   { fill: '#2f2a24', stroke: '#000', big: '🎰', bigSize: 26, label: 'カジノ', lc: '#ffd36b' },
        exchange: { fill: '#dcecf8', stroke: '#6aa2cf', big: '📈', bigSize: 26, label: '証券所', lc: '#2b5f8a' },
      }[n.type];
      if (n.type === 'mark') {
        const red = n.mark === 'heart' || n.mark === 'diamond';
        const p = g.players[g.turn];
        const have = p && p.marks[n.mark];
        body = `<rect class="tile" width="${W}" height="${W}" rx="8" fill="#fffdf8" stroke="${red ? '#d23c3c' : '#333'}" stroke-width="2"/>
          <text class="t-big" x="${W / 2}" y="${W / 2 + 15}" font-size="44" fill="${red ? '#d23c3c' : '#2f2a24'}" opacity="${have ? 0.3 : 1}">${SYM[n.mark]}</text>
          ${have ? `<text class="t-small" x="${W / 2}" y="${W - 6}" fill="#2e8b57">取得済</text>` : ''}`;
      } else {
        body = `<rect class="tile" width="${W}" height="${W}" rx="8" fill="${deco.fill}" stroke="${deco.stroke}" stroke-width="2"/>
          <text class="t-big" x="${W / 2}" y="${W / 2 + 6}" font-size="${deco.bigSize}" fill="${deco.bc || deco.lc}">${deco.big}</text>
          <text class="t-small" x="${W / 2}" y="${W - 8}" fill="${deco.lc}">${deco.label}</text>`;
      }
    }
    let arrow = '';
    if (isChoice) {
      const p = g.players[t.pid];
      const c = NODES[p.node];
      arrow = `<text class="arrow-label" x="${W / 2}" y="${W / 2}">${dirArrow(c, n)}</text>`;
    }
    return `<g class="${cls}" data-node="${n.id}" transform="translate(${n.x * CELL + PAD},${n.y * CELL + PAD})">${body}
      <rect class="hl" width="${W}" height="${W}" rx="8" fill="none" stroke="none"/>${arrow}</g>`;
  }

  function dirArrow(from, to) {
    const dx = to.x - from.x, dy = to.y - from.y;
    if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? '→' : '←';
    return dy > 0 ? '↓' : '↑';
  }

  const TOKEN_OFF = [[-22, -22], [22, -22], [-22, 22], [22, 22]];
  function tokensSVG() {
    let s = '';
    for (const p of g.players) {
      if (p.bankrupt) continue;
      const n = NODES[p.node];
      const [ox, oy] = TOKEN_OFF[p.id];
      const cx = n.x * CELL + CELL / 2 + ox, cy = n.y * CELL + CELL / 2 + oy;
      const isCur = !g.over && p.id === g.turn;
      s += `<g class="token${isCur ? ' cur' : ''}" style="transform: translate(${cx}px, ${cy}px)">
        ${isCur ? `<circle class="ring" r="12" stroke="${p.color}"/>` : ''}
        <circle r="${isCur ? 12 : 10}" fill="${p.color}"/>
        <text>${esc(p.name.slice(0, 1))}</text></g>`;
    }
    return s;
  }

  let roads = null;
  function renderBoard() {
    const t = E.pending(g);
    roads = roads || roadsSVG();
    const tiles = NODES.map(n => tileSVG(n, t)).join('');
    // トークンはtransformの遷移アニメーションのため、要素を使い回す
    const svg = $('#board-svg');
    if (!svg.querySelector('#tiles')) svg.innerHTML = roads + '<g id="tiles"></g><g id="tokens"></g>';
    svg.querySelector('#tiles').innerHTML = tiles;
    updateTokens(svg.querySelector('#tokens'));
  }
  function updateTokens(layer) {
    const tmp = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    tmp.innerHTML = tokensSVG();
    const fresh = Array.from(tmp.children);
    const old = Array.from(layer.children);
    if (old.length !== fresh.length) { layer.innerHTML = tokensSVG(); return; }
    fresh.forEach((f, i) => {
      const o = old[i];
      o.setAttribute('class', f.getAttribute('class'));
      o.setAttribute('style', f.getAttribute('style'));
      o.innerHTML = f.innerHTML;
    });
  }

  // ---------- 盤内の4区画 ----------
  function renderOverlays() {
    const p = g.players[g.turn];
    const t = E.pending(g);
    $('#ov-turn').className = 'ov ov-nw ov-turn';
    const remain = g.dice && g.remaining > 0 ? `残り ${g.remaining} 歩` : g.dice ? 'ゴール' : '';
    $('#ov-turn').innerHTML = `
      <div class="round">ラウンド ${Math.min(g.round, g.cfg.maxRounds)}${g.cfg.maxRounds < 999 ? ' / ' + g.cfg.maxRounds : ''}　目標 ${fmt(g.cfg.target)}</div>
      <div class="who" style="color:${p.color}">${esc(p.name)} の番</div>
      <div class="dice${ui.diceAnim ? ' rolling' : ''}">${g.dice ? (DICE[g.dice] || g.dice) : '🎲'}</div>
      <div class="remain">${remain}</div>
      <div class="state">${E.stateName(g)}</div>`;
    ui.diceAnim = false;

    // ビンゴ
    const pick = t && t.k === 'chance' && !g.players[t.pid].cpu;
    $('#ov-bingo').innerHTML = `<h4>チャンスカード（3つ揃えてビンゴ）</h4><div class="bingo">${g.bingo.slots.map((s, i) => {
      if (s.owner === null) return `<div class="slot back${pick ? ' pickable' : ''}" data-slot="${i}">?</div>`;
      const c = E.CARDS[s.card];
      return `<div class="slot open" style="background:${g.players[s.owner].color}" title="${esc(c.text)}">${esc(c.title)}</div>`;
    }).join('')}</div>`;

    renderInfo();

    // エリアと株価
    $('#ov-areas').innerHTML = `<h4>エリア・株価</h4><div class="areas">${g.areas.map(a => {
      const price = E.stockPrice(g, a.id);
      const base = Math.round(a.shopIds.reduce((t2, id) => t2 + g.shops[id].base, 0) / a.shopIds.length * g.cfg.stockRate);
      const cls = price > base ? 'up' : price < base ? 'down' : '';
      const owners = a.shopIds.map(id => {
        const o = g.shops[id].owner;
        return `<i style="${o !== null ? 'background:' + g.players[o].color : ''}"></i>`;
      }).join('');
      return `<div class="area-row${highlightArea() === a.id ? ' hl' : ''}"><span class="sw" style="background:${a.color}"></span><span>${esc(a.name)}</span>
        <span class="owners">${owners}</span><span class="sp ${cls}">${num(price)}G</span></div>`;
    }).join('')}</div>`;
  }

  function renderInfo() {
    const el = $('#ov-info');
    if (ui.info === null) {
      const card = g.lastCard ? `<div class="event-card">🃏 <b>${esc(g.players[g.lastCard.pid].name)}</b>: ${esc(g.lastCard.title)} — ${esc(g.lastCard.text)}</div>` : '';
      el.innerHTML = `<h4>マス情報</h4><div class="info-hint">マスをクリックすると詳細が見られます。<br>👑＝エリア独占　▲＝増資済み<br>同じエリアを集めるほど買い物料と増資限度額が跳ね上がります。</div>${card}`;
      return;
    }
    const n = NODES[ui.info];
    if (n.type !== 'shop') {
      const desc = {
        bank: '4マークを集めて戻るとレベルアップ＆サラリー。通過・停止で株を買える。止まると増資もできる。',
        mark: `${SYM[n.mark]} マーク。通過するだけで獲得できる。`,
        chance: 'チャンスカードを1枚めくる。自分のカードが一列に揃うとビンゴボーナス。',
        casino: 'ハイ(4-6)かロー(1-3)に賭ける。当たれば賭け金と同額をもらえる。',
        exchange: '止まると銀行と同じように株を買える。',
      }[n.type];
      el.innerHTML = `<div class="info-title">${esc(n.name)}</div><div class="info-hint">${desc}</div>`;
      return;
    }
    const s = g.shops[n.id];
    const a = g.areas[s.area];
    const owner = s.owner !== null ? g.players[s.owner] : null;
    el.innerHTML = `<div class="info-title">${esc(s.name)} <span class="chip" style="background:${a.color}">${esc(a.name)}</span></div>
      <dl class="info-grid">
        <dt>所有者</dt><dd style="color:${owner ? owner.color : 'inherit'}">${owner ? esc(owner.name) : '空き店'}</dd>
        <dt>店価格</dt><dd>${fmt(E.shopPrice(s))}（初期 ${fmt(s.base)}）</dd>
        <dt>買い物料</dt><dd>${owner ? fmt(E.toll(g, s.id)) + `（エリア${E.areaCount(g, s.area, s.owner)}軒）` : '—'}</dd>
        <dt>増資</dt><dd>${owner ? `${fmt(s.invested)} / 限度 ${fmt(E.investCap(g, s.id))}` : '—'}</dd>
        <dt>5倍買い</dt><dd>${owner ? (E.isMonopoly(g, s.area, s.owner) ? '不可（独占中）' : fmt(E.shopPrice(s) * g.cfg.buyoutMult)) : '—'}</dd>
        <dt>エリア株価</dt><dd>${fmt(E.stockPrice(g, s.area))}</dd>
      </dl>`;
  }

  // ---------- プレイヤー ----------
  function renderPlayers() {
    $('#players').innerHTML = g.players.map(p => {
      const nw = E.netWorth(g, p.id);
      const pct = Math.min(100, nw / g.cfg.target * 100);
      const shops = E.ownedShops(g, p.id).length;
      const marks = E.MARKS.map(m => `<span class="${p.marks[m] ? 'on' : ''} ${m === 'heart' || m === 'diamond' ? 'r' : ''}">${SYM[m]}</span>`).join('');
      return `<div class="pcard${p.id === g.turn && !g.over ? ' cur' : ''}${p.bankrupt ? ' bankrupt' : ''}" style="--pc:${p.color}">
        <div class="ptop"><span class="pname">${esc(p.name)}</span><span class="tag">${p.bankrupt ? '破産' : p.cpu ? 'CPU' : '人間'}</span><span class="lv">Lv${p.level}</span></div>
        <div class="marks">${marks}</div>
        <div class="money"><span>現金 ${num(p.cash)}</span><span class="nw">総 ${num(nw)}</span></div>
        <div class="bar"><i style="width:${pct}%"></i></div>
        <div class="psub">店 ${shops}軒 ${num(E.shopTotal(g, p.id))}G ／ 株 ${num(E.stockTotal(g, p.id))}G</div>
      </div>`;
    }).join('');
  }

  // ---------- ログとトースト ----------
  function renderLog() {
    const el = $('#log');
    const items = g.log.slice(-120);
    el.innerHTML = items.map(l => `<li class="${l.cls}">${esc(l.msg)}</li>`).join('');
    el.scrollTop = el.scrollHeight;
    const fresh = g.log.filter(l => l.n > ui.lastLog && TOAST_CLS.has(l.cls));
    if (ui.lastLog > 0 && speed !== 'turbo') fresh.slice(-3).forEach(l => toast(l.msg, l.cls));
    if (g.log.length) ui.lastLog = g.log[g.log.length - 1].n;
  }
  function toast(msg, cls) {
    const box = $('#toasts');
    const d = document.createElement('div');
    d.className = 'toast ' + cls;
    d.textContent = msg;
    box.appendChild(d);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => d.classList.add('out'), 2300);
    setTimeout(() => d.remove(), 2800);
  }

  // ---------- 操作パネル ----------
  function header(p, title) {
    return `<h3><span class="dot" style="background:${p.color}"></span>${esc(p.name)}：${title}</h3>`;
  }
  function areaOptions(filter, selected) {
    return g.areas.filter(filter).map(a =>
      `<option value="${a.id}"${a.id === selected ? ' selected' : ''}>${esc(a.name)}（${fmt(E.stockPrice(g, a.id))}）</option>`).join('');
  }

  const PANELS = {
    preRoll(t, p) {
      if (ui.mode === 'sell') {
        const held = g.areas.filter(a => p.stocks[a.id] > 0);
        if (!held.length) { ui.mode = 'main'; return PANELS.preRoll(t, p); }
        return header(p, '株を売る') + `
          <div class="row"><select id="sell-area">${areaOptions(a => p.stocks[a.id] > 0)}</select>
          <input type="number" id="sell-count" min="1" value="1" style="width:80px">株</div>
          <div class="row presets"><button data-act="preset" data-for="sell-count" data-v="1">1</button><button data-act="preset" data-for="sell-count" data-v="9">9</button><button data-act="preset" data-for="sell-count" data-v="all">全部</button></div>
          <div class="preview" id="pv-sell"></div>
          <div class="btns"><button data-act="mode" data-mode="main">戻る</button><button class="primary" data-act="sell">売る</button></div>`;
      }
      if (ui.mode === 'trade') return header(p, '交渉') + tradeForm(p);
      const canSell = p.stocks.some(n => n > 0);
      const canTrade = p.proposals < g.cfg.maxProposals && g.players.some(q => q.id !== p.id && !q.bankrupt && E.ownedShops(g, q.id).length + E.ownedShops(g, p.id).length > 0);
      return header(p, 'あなたの番') + `
        <p class="muted">サイコロを振る前に、株を売ったり他のプレイヤーと交渉したりできます。</p>
        <div class="btns"><button class="primary big" data-act="roll">🎲 サイコロを振る</button></div>
        <div class="btns"><button data-act="mode" data-mode="sell" ${canSell ? '' : 'disabled'}>株を売る</button>
        <button data-act="mode" data-mode="trade" ${canTrade ? '' : 'disabled'}>交渉する（残り${g.cfg.maxProposals - p.proposals}回）</button></div>`;
    },

    branch(t, p) {
      const c = NODES[p.node];
      return header(p, '進む方向') + `<p>分かれ道です。残り <b>${g.remaining}</b> 歩。盤上の点滅しているマスをクリックしても選べます。</p>
        <div class="btns">${t.options.map(id => `<button class="big" data-act="branch" data-node="${id}">${dirArrow(c, NODES[id])} ${esc(NODES[id].name)}</button>`).join('')}</div>`;
    },

    buyShop(t, p) {
      const s = g.shops[t.shop];
      const a = g.areas[s.area];
      const price = E.shopPrice(s);
      const mine = E.areaCount(g, s.area, p.id);
      const mult = (g.cfg.tollMult[a.shopIds.length] || g.cfg.tollMult[4])[mine + 1];
      return header(p, '空き店') + `<p><b>「${esc(s.name)}」</b>（<span style="color:${a.color}">${esc(a.name)}</span>）が空いています。</p>
        <div class="preview">価格 <b>${fmt(price)}</b>　→ 購入後の現金 ${fmt(p.cash - price)}<br>
        買うと${a.name}で${mine + 1}軒目（買い物料 ×${mult}）。買い物料 約 ${fmt(price * g.cfg.tollRate * mult)}</div>
        <div class="btns"><button data-act="pass">見送る</button><button class="primary" data-act="buy">買う</button></div>`;
    },

    invest(t, p) {
      const shops = E.ownedShops(g, p.id).filter(s => E.investRoom(g, s.id) > 0);
      const focus = shops.some(s => s.id === t.focus) ? t.focus : shops[0].id;
      return header(p, '増資') + `<p class="muted">自分の店に増資すると店価格・買い物料・エリア株価が上がります。</p>
        <div class="list">${shops.map(s => `<label><input type="radio" name="inv-shop" value="${s.id}"${s.id === focus ? ' checked' : ''}>
          <span class="sw" style="background:${g.areas[s.area].color}"></span><span class="grow">${esc(s.name)}</span>
          <span class="muted">あと${num(E.investRoom(g, s.id))}</span></label>`).join('')}</div>
        <div class="row"><input type="range" id="inv-range" min="0" step="10"><input type="number" id="inv-amount" min="0" step="10" style="width:90px">G</div>
        <div class="row presets"><button data-act="preset" data-for="inv-amount" data-v="100">100</button><button data-act="preset" data-for="inv-amount" data-v="300">300</button><button data-act="preset" data-for="inv-amount" data-v="half">半分</button><button data-act="preset" data-for="inv-amount" data-v="all">最大</button></div>
        <div class="preview" id="pv-invest"></div>
        <div class="btns"><button data-act="pass">しない</button><button class="primary" data-act="invest">増資する</button></div>`;
    },

    stockBuy(t, p) {
      const rows = stockRows(p);
      const ok = rows.filter(r => r.max > 0);
      const title = t.where === 'exchange' ? '証券所で株を買う' : '銀行で株を買う';
      if (!ok.length) {
        return header(p, title) + `<p>今は買える株がありません（${p.cash <= 0 ? '現金がありません' : '資金不足または上限'}）。</p>
          <div class="btns"><button class="primary" data-act="pass">閉じる</button></div>`;
      }
      const sel = ok.find(r => r.a.id === ui.stockArea) || ok.slice().sort((x, y) => y.mine - x.mine || y.held - x.held)[0];
      ui.stockArea = sel.a.id;
      const dots = a => a.shopIds.map(id => {
        const o = g.shops[id].owner;
        return `<i style="${o !== null ? 'background:' + g.players[o].color : ''}"></i>`;
      }).join('');
      return header(p, title) + `
        <p class="muted">8エリアのうち1つを選んで購入（1エリア${g.cfg.maxShares}株まで）。選んだエリアの店は盤面で強調表示されます。</p>
        <div class="stk-list">${rows.map(r => `
          <label class="stk-row${r.max ? '' : ' off'}${r.a.id === sel.a.id ? ' on' : ''}">
            <input type="radio" name="stk-area" value="${r.a.id}"${r.a.id === sel.a.id ? ' checked' : ''}${r.max ? '' : ' disabled'}>
            <span class="sw" style="background:${r.a.color}"></span>
            <span class="nm"><b>${esc(r.a.name)}</b><span class="dots">${dots(r.a)}</span>${r.mine ? `<span class="mine">自分の店${r.mine}軒</span>` : ''}</span>
            <span class="pr">${num(r.price)}G</span>
            <span class="st">${r.held ? `保有${r.held}株<br>` : ''}${r.max ? `最大${r.max}株` : `<span class="warn">${r.reason}</span>`}</span>
          </label>`).join('')}</div>
        <div class="row"><input type="number" id="stk-count" min="1" value="10" style="width:80px">株
          <span class="presets"><button data-act="preset" data-for="stk-count" data-v="1">1</button><button data-act="preset" data-for="stk-count" data-v="9">9</button><button data-act="preset" data-for="stk-count" data-v="10">10</button><button data-act="preset" data-for="stk-count" data-v="all">最大</button></span></div>
        <div class="preview" id="pv-stock"></div>
        <div class="btns"><button data-act="pass">買わない</button><button class="primary" data-act="stock">買う</button></div>`;
    },

    buyout(t, p) {
      const s = g.shops[t.shop];
      const owner = g.players[s.owner];
      return header(p, '5倍買い') + `<p>${esc(owner.name)} の「${esc(s.name)}」を <b>${fmt(t.cost)}</b>（店価格の5倍）で強制買収できます。代金は ${esc(owner.name)} に支払われます。</p>
        <div class="preview">買収後の現金 ${fmt(p.cash - t.cost)}　/ ${esc(g.areas[s.area].name)}の所有 ${E.areaCount(g, s.area, p.id)}→${E.areaCount(g, s.area, p.id) + 1}軒</div>
        <div class="btns"><button data-act="pass">しない</button><button class="danger" data-act="buyout">買収する</button></div>`;
    },

    chance(t, p) {
      return header(p, 'チャンス') + `<p>盤面右上のカードか、下のマスから1枚選んでください。自分のカードが縦・横・斜めに3枚揃うとビンゴ！</p>
        <div class="row" style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px">${g.bingo.slots.map((s, i) => s.owner === null
          ? `<button data-act="pick" data-slot="${i}">? ${i + 1}</button>`
          : `<button disabled style="background:${g.players[s.owner].color};color:#fff">${esc(E.CARDS[s.card].title)}</button>`).join('')}</div>`;
    },

    casino(t, p) {
      const bets = [100, 200, 500].filter(b => b <= p.cash);
      return header(p, 'カジノ') + `<p>サイコロの出目がハイ(4〜6)かロー(1〜3)かを当てれば、賭け金と同額がもらえます。</p>
        <div class="row">${bets.map((b, i) => `<label><input type="radio" name="bet" value="${b}"${i === 0 ? ' checked' : ''}> ${b}G</label>`).join('')}</div>
        <div class="btns"><button class="primary" data-act="bet" data-guess="low">ロー (1-3)</button><button class="primary" data-act="bet" data-guess="high">ハイ (4-6)</button></div>
        <div class="btns"><button data-act="pass">遊ばない</button></div>`;
    },

    trade(t, p) {
      const o = t.offer;
      const from = g.players[o.from];
      return header(p, '交渉の申し込み') + `<p><b style="color:${from.color}">${esc(from.name)}</b> から交渉が来ました。</p>
        <div class="preview">${esc(E.describeOffer(g, o))}</div>
        ${o.take.map(sid => { const s = g.shops[sid]; return `<p class="muted">「${esc(s.name)}」価格 ${fmt(E.shopPrice(s))}・現在の買い物料 ${fmt(E.toll(g, sid))}</p>`; }).join('')}
        <div class="btns"><button data-act="reject">断る</button><button class="primary" data-act="accept">受ける</button></div>`;
    },

    liquidate(t, p) {
      const stocks = g.areas.filter(a => p.stocks[a.id] > 0);
      const shops = E.ownedShops(g, p.id);
      return header(p, '資産の売却') + `<p class="warn">現金が <b>${fmt(-p.cash)}</b> 不足しています。プラスになるまで株や店を売ってください。</p>
        ${stocks.length ? `<div class="row"><select id="liq-area">${areaOptions(a => p.stocks[a.id] > 0)}</select>
          <input type="number" id="liq-count" min="1" value="1" style="width:70px">株
          <button data-act="liqStock">株を売る</button></div><div class="preview" id="pv-liq"></div>` : ''}
        <div class="list" style="margin-top:8px">${shops.map(s => `<div class="li"><span class="sw" style="background:${g.areas[s.area].color}"></span>
          <span class="grow">${esc(s.name)}</span><button data-act="liqShop" data-shop="${s.id}">${fmt(E.shopPrice(s) * g.cfg.shopSellRate)}で売る</button></div>`).join('')}</div>`;
    },
  };

  function stockRows(p) {
    return g.areas.map(a => {
      const price = E.stockPrice(g, a.id);
      const room = g.cfg.maxShares - p.stocks[a.id];
      const max = Math.max(0, Math.min(room, Math.floor(Math.max(0, p.cash) / price)));
      return { a, price, max, held: p.stocks[a.id], mine: E.areaCount(g, a.id, p.id), reason: room <= 0 ? '上限' : '資金不足' };
    });
  }

  // 人間が株購入中なら、選択中のエリアを返す（盤面の強調表示用）
  function highlightArea() {
    const t = g && E.pending(g);
    return t && t.k === 'stockBuy' && !g.players[t.pid].cpu && ui.stockArea !== undefined ? ui.stockArea : null;
  }

  function tradeForm(p) {
    const others = g.players.filter(q => q.id !== p.id && !q.bankrupt);
    const to = ui.tradeTo !== undefined && others.some(q => q.id === ui.tradeTo) ? ui.tradeTo : others[0].id;
    ui.tradeTo = to;
    const shopRow = (s, name) => `<label><input type="checkbox" name="${name}" value="${s.id}"><span class="sw" style="background:${g.areas[s.area].color}"></span>
      <span class="grow">${esc(s.name)}</span><span class="muted">${num(E.shopPrice(s))}</span></label>`;
    const theirs = E.ownedShops(g, to);
    const mine = E.ownedShops(g, p.id);
    return `<div class="row">相手: <select id="trade-to">${others.map(q => `<option value="${q.id}"${q.id === to ? ' selected' : ''}>${esc(q.name)}</option>`).join('')}</select></div>
      <div class="trade-cols">
        <div><h4>もらう店</h4><div class="list">${theirs.map(s => shopRow(s, 'take')).join('') || '<div class="li muted">なし</div>'}</div></div>
        <div><h4>渡す店</h4><div class="list">${mine.map(s => shopRow(s, 'give')).join('') || '<div class="li muted">なし</div>'}</div></div>
      </div>
      <div class="row"><select id="trade-dir"><option value="pay">こちらが支払う</option><option value="get">相手からもらう</option></select>
        <input type="number" id="trade-cash" min="0" step="10" value="0" style="width:100px">G</div>
      <div class="btns"><button data-act="mode" data-mode="main">戻る</button><button class="primary" data-act="propose">提案する</button></div>`;
  }

  function renderPanel(force) {
    const t = E.pending(g);
    const key = g.over ? 'over' : t ? `${g.log.length}|${g.logSeq}|${JSON.stringify(t)}|${ui.mode}|${ui.tradeTo}` : 'auto';
    if (!force && key === ui.panelKey) return;
    ui.panelKey = key;
    const el = $('#panel');
    hideError();
    if (g.over) { el.innerHTML = gameOverHTML(); return; }
    if (!t) { el.innerHTML = `<div class="waiting"><span class="spinner"></span>${esc(g.players[g.turn].name)} が移動中…</div>`; return; }
    const p = g.players[t.pid];
    if (p.cpu) { el.innerHTML = `<div class="waiting"><span class="spinner"></span>${esc(p.name)} が考え中…</div>`; return; }
    el.innerHTML = PANELS[t.k](t, p);
    updatePreview();
  }

  function gameOverHTML() {
    const w = g.players[g.winner];
    const rows = E.ranking(g).map((r, i) => {
      const p = g.players[r.id];
      return `<tr><td>${i + 1}</td><td style="color:${p.color};font-weight:800">${esc(p.name)}${p.bankrupt ? '（破産）' : ''}</td>
        <td>${num(p.cash)}</td><td>${num(E.shopTotal(g, p.id))}</td><td>${num(E.stockTotal(g, p.id))}</td><td><b>${num(Math.max(0, r.worth))}</b></td></tr>`;
    }).join('');
    return `<h3>🏆 ${esc(w.name)} の優勝！</h3>
      <p class="muted">${{ target: '目標総資産を達成して銀行に到着しました。', rounds: '規定ラウンドが終了しました。', lastStanding: '最後の1人になりました。' }[g.endReason]}（${g.round > g.cfg.maxRounds ? g.cfg.maxRounds : g.round}ラウンド）</p>
      <table class="ranking"><tr><th>#</th><th>名前</th><th>現金</th><th>店</th><th>株</th><th>総資産</th></tr>${rows}</table>
      <div class="btns"><button class="primary" data-act="newgame">もう一度遊ぶ</button></div>`;
  }

  // 入力に応じたプレビュー表示
  function updatePreview() {
    const t = E.pending(g);
    if (!t) return;
    const p = g.players[t.pid];
    const val = id => { const e = document.getElementById(id); return e ? e.value : null; };

    if (document.getElementById('pv-sell') || document.getElementById('pv-liq')) {
      const isLiq = !!document.getElementById('pv-liq');
      const aid = +val(isLiq ? 'liq-area' : 'sell-area');
      const cEl = document.getElementById(isLiq ? 'liq-count' : 'sell-count');
      cEl.max = p.stocks[aid];
      const c = Math.max(0, Math.min(+cEl.value || 0, p.stocks[aid]));
      const price = E.stockPrice(g, aid);
      document.getElementById(isLiq ? 'pv-liq' : 'pv-sell').innerHTML =
        `保有 ${p.stocks[aid]}株 × ${fmt(price)} ／ 売却額 <b>${fmt(price * c)}</b>` +
        (c >= g.cfg.bigTrade ? `<br><span class="warn">10株以上の売却で株価が10%下がります</span>` : '');
    }
    if (document.getElementById('pv-stock')) {
      const aid = +document.querySelector('input[name=stk-area]:checked').value;
      const price = E.stockPrice(g, aid);
      const max = Math.max(0, Math.min(g.cfg.maxShares - p.stocks[aid], Math.floor(p.cash / price)));
      const cEl = document.getElementById('stk-count');
      cEl.max = max;
      const c = Math.max(0, +cEl.value || 0);
      const a = g.areas[aid];
      document.getElementById('pv-stock').innerHTML =
        `株価 ${fmt(price)} ／ 保有 ${p.stocks[aid]}株 ／ 最大 ${max}株<br>代金 <b>${fmt(price * c)}</b> → 残り現金 ${fmt(p.cash - price * c)}<br>` +
        `<span class="muted">あなたの${esc(a.name)}の店: ${E.areaCount(g, aid, p.id)}軒</span>` +
        (c >= g.cfg.bigTrade ? `<br><span class="up">10株以上の購入で株価が5%上がります</span>` : '') +
        (c > max ? `<br><span class="warn">購入できる上限を超えています</span>` : '');
    }
    if (document.getElementById('pv-invest')) {
      const r = document.querySelector('input[name=inv-shop]:checked');
      const s = g.shops[+r.value];
      const max = Math.min(E.investRoom(g, s.id), Math.max(0, p.cash));
      const range = document.getElementById('inv-range');
      const amt = document.getElementById('inv-amount');
      range.max = max;
      amt.max = max;
      if (+amt.value > max) amt.value = max;
      if (amt.value === '') amt.value = Math.min(max, Math.round(max / 2 / 10) * 10);
      range.value = amt.value;
      const a = Math.max(0, +amt.value || 0);
      const before = { price: E.shopPrice(s), toll: E.toll(g, s.id), stock: E.stockPrice(g, s.area) };
      s.invested += a;
      const after = { price: E.shopPrice(s), toll: E.toll(g, s.id), stock: E.stockPrice(g, s.area) };
      s.invested -= a;
      document.getElementById('pv-invest').innerHTML =
        `店価格 ${num(before.price)} → <b>${num(after.price)}</b><br>買い物料 ${num(before.toll)} → <b>${num(after.toll)}</b><br>` +
        `${esc(g.areas[s.area].name)}株 ${num(before.stock)} → <b>${num(after.stock)}</b>（保有 ${p.stocks[s.area]}株）<br>` +
        `<span class="muted">増資可能 最大 ${fmt(max)}　/ 残り現金 ${fmt(p.cash - a)}</span>`;
    }
  }

  function presetValue(id, v) {
    const el = document.getElementById(id);
    if (v === 'all') el.value = el.max || 0;
    else if (v === 'half') el.value = Math.round((+el.max || 0) / 2 / 10) * 10;
    else el.value = v;
    updatePreview();
  }

  function onPanelClick(e) {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const act = b.dataset.act;
    if (act === 'newgame') return openSetup();
    const t = E.pending(g);
    if (!t) return;
    const val = id => document.getElementById(id).value;
    switch (act) {
      case 'mode': ui.mode = b.dataset.mode; renderPanel(true); return;
      case 'preset': presetValue(b.dataset.for, b.dataset.v); return;
      case 'roll': return doAct({ type: 'roll' });
      case 'sell': return doAct({ type: 'sellStock', area: +val('sell-area'), count: +val('sell-count') });
      case 'propose': {
        const take = Array.from(document.querySelectorAll('input[name=take]:checked')).map(x => +x.value);
        const give = Array.from(document.querySelectorAll('input[name=give]:checked')).map(x => +x.value);
        const amount = Math.max(0, +val('trade-cash') || 0);
        const cash = val('trade-dir') === 'pay' ? amount : -amount;
        return doAct({ type: 'propose', to: +val('trade-to'), take, give, cash });
      }
      case 'branch': return doAct({ type: 'branch', node: +b.dataset.node });
      case 'buy': case 'pass': case 'buyout': case 'accept': case 'reject': return doAct({ type: act });
      case 'invest': {
        const r = document.querySelector('input[name=inv-shop]:checked');
        return doAct({ type: 'invest', shop: +r.value, amount: +val('inv-amount') });
      }
      case 'stock': return doAct({ type: 'buyStock', area: +document.querySelector('input[name=stk-area]:checked').value, count: +val('stk-count') });
      case 'pick': return doAct({ type: 'pick', slot: +b.dataset.slot });
      case 'bet': {
        const r = document.querySelector('input[name=bet]:checked');
        if (!r) return showError('賭け金を選んでください');
        return doAct({ type: 'bet', amount: +r.value, guess: b.dataset.guess });
      }
      case 'liqStock': return doAct({ type: 'sellStock', area: +val('liq-area'), count: +val('liq-count') });
      case 'liqShop': return doAct({ type: 'sellShop', shop: +b.dataset.shop });
    }
  }

  function onPanelInput(e) {
    if (e.target.id === 'inv-range') document.getElementById('inv-amount').value = e.target.value;
    if (e.target.id === 'trade-to') { ui.tradeTo = +e.target.value; renderPanel(true); return; }
    if (e.target.name === 'stk-area') {
      ui.stockArea = +e.target.value;
      document.querySelectorAll('.stk-row').forEach(r => r.classList.toggle('on', r.querySelector('input').checked));
      renderBoard();
      renderOverlays();
    }
    updatePreview();
  }

  function showError(msg) {
    const el = $('#panel-error');
    el.textContent = msg;
    el.hidden = false;
  }
  function hideError() { $('#panel-error').hidden = true; }

  function doAct(a) {
    const t = E.pending(g);
    const r = E.act(g, t.pid, a);
    if (r.error) { showError(r.error); return; }
    if (!E.pending(g) || E.pending(g).k !== 'preRoll') ui.mode = 'main';
    if (a.type === 'roll') ui.diceAnim = true;
    save();
    render();
    schedule(a.type === 'roll' ? SP().dice : 60);
  }

  // ---------- 盤面クリック ----------
  function onBoardClick(e) {
    const slot = e.target.closest('[data-slot]');
    const t = g && E.pending(g);
    if (slot && t && t.k === 'chance' && !g.players[t.pid].cpu) return doAct({ type: 'pick', slot: +slot.dataset.slot });
    const nd = e.target.closest('[data-node]');
    if (!nd) return;
    const id = +nd.dataset.node;
    if (t && t.k === 'branch' && !g.players[t.pid].cpu && t.options.includes(id)) return doAct({ type: 'branch', node: id });
    ui.info = ui.info === id ? null : id;
    renderBoard();
    renderInfo();
  }

  // ---------- 進行ループ ----------
  function render() {
    renderBoard();
    renderOverlays();
    renderPlayers();
    renderPanel();
    renderLog();
  }

  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(step, ms);
  }

  function step() {
    timer = null;
    if (!g) return;
    if (g.over) { render(); save(); return; }
    let t = E.pending(g);
    if (!t) {
      // 自動進行: 1マス移動ごとに描画して間を空ける
      let r;
      let guard = 0;
      do { r = E.tick(g); guard++; } while (!g.over && !E.pending(g) && r.k !== 'move' && r.k !== 'land' && guard < 500);
      render();
      schedule(r.k === 'move' ? SP().move : r.k === 'land' ? SP().event : 0);
      return;
    }
    const p = g.players[t.pid];
    if (p.cpu) {
      const a = AI.decide(g);
      let r = E.act(g, t.pid, a);
      if (r.error) {
        console.warn('CPUの行動エラー', t, a, r.error);
        r = E.act(g, t.pid, t.k === 'preRoll' ? { type: 'roll' } : { type: 'pass' });
        if (r.error) { console.error('回復できません', r.error); return; }
      }
      if (a && a.type === 'roll') ui.diceAnim = true;
      render();
      save();
      const next = E.pending(g);
      schedule(a && a.type === 'roll' ? SP().dice : next && !g.players[next.pid].cpu ? 200 : SP().think);
      return;
    }
    render(); // 人間の入力待ち
  }

  // ---------- 保存 ----------
  function save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(g)); } catch (e) { /* 容量超過などは無視 */ }
  }
  function loadSave() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY));
      return s && s.version === 1 && !s.over ? s : null;
    } catch (e) { return null; }
  }

  // ---------- 設定画面 ----------
  const SEAT_COLORS = ['#e53935', '#1e88e5', '#43a047', '#f9a825'];
  function openSetup() {
    const prev = JSON.parse(localStorage.getItem('mr-seats') || 'null') || [
      { name: 'あなた', kind: 'human' }, { name: 'ミナト', kind: 'cpu' }, { name: 'ハルカ', kind: 'cpu' }, { name: 'ゲンさん', kind: 'cpu' }];
    $('#seats').innerHTML = prev.map((s, i) => `<div class="seat"><span class="sw" style="background:${SEAT_COLORS[i]}"></span>
      <input type="text" id="seat-name-${i}" value="${esc(s.name)}" maxlength="10">
      <select id="seat-kind-${i}"><option value="human"${s.kind === 'human' ? ' selected' : ''}>人間</option><option value="cpu"${s.kind === 'cpu' ? ' selected' : ''}>CPU</option>${i >= 2 ? `<option value="none"${s.kind === 'none' ? ' selected' : ''}>参加しない</option>` : ''}</select></div>`).join('');
    $('#btn-resume').hidden = !loadSave();
    $('#setup').hidden = false;
  }

  function startGame() {
    const seats = [0, 1, 2, 3].map(i => ({ name: $('#seat-name-' + i).value.trim() || 'P' + (i + 1), kind: $('#seat-kind-' + i).value }));
    localStorage.setItem('mr-seats', JSON.stringify(seats));
    const players = seats.filter(s => s.kind !== 'none').map(s => ({ name: s.name, cpu: s.kind === 'cpu' }));
    g = E.createGame({ players, config: { target: +$('#opt-target').value, maxRounds: +$('#opt-rounds').value } });
    begin();
  }

  function begin() {
    $('#setup').hidden = true;
    ui.mode = 'main';
    ui.info = null;
    ui.panelKey = null;
    ui.lastLog = g.log.length ? g.log[g.log.length - 1].n : 0;
    save();
    render();
    schedule(300);
  }

  // ---------- 初期化 ----------
  function init() {
    $('#speed').value = speed;
    $('#speed').addEventListener('change', e => { speed = e.target.value; localStorage.setItem('mr-speed', speed); });
    $('#panel').addEventListener('click', onPanelClick);
    $('#panel').addEventListener('input', onPanelInput);
    $('#board').addEventListener('click', onBoardClick);
    $('#btn-new').addEventListener('click', openSetup);
    $('#btn-rules').addEventListener('click', () => { $('#rules').hidden = false; });
    $('#btn-start').addEventListener('click', startGame);
    $('#btn-resume').addEventListener('click', () => { g = loadSave(); if (g) begin(); });
    document.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => { $('#' + b.dataset.close).hidden = true; }));
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') { $('#rules').hidden = true; if (g) $('#setup').hidden = true; }
      // スペースキーでサイコロ
      if (e.key === ' ' && g && $('#setup').hidden && !['INPUT', 'SELECT', 'BUTTON'].includes(document.activeElement.tagName)) {
        const t = E.pending(g);
        if (t && t.k === 'preRoll' && !g.players[t.pid].cpu && ui.mode === 'main') { e.preventDefault(); doAct({ type: 'roll' }); }
      }
    });

    const saved = loadSave();
    if (saved) { g = saved; begin(); }
    else openSetup();
  }

  // デバッグ用
  window.MR_UI = { get game() { return g; }, refresh() { ui.panelKey = null; render(); schedule(50); } };
  init();
})();
