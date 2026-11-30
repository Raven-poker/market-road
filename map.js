// マップ定義: 9×9グリッド上の「田」の字型グラフ（全45マス・8エリア・32店舗）
// 中央=銀行、十字の腕にマーク、外周に高価なエリアを配置する。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MR_MAP = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SIZE = 9;
  const C = 4; // 中心座標

  // エリア定義（base = エリア平均の初期価格）
  const AREAS = [
    { name: '中央広場', color: '#e8a33d', base: 90,  shops: ['屋台', '花屋', '本屋', '喫茶店'] },
    { name: '朝市通り', color: '#7cb342', base: 140, shops: ['八百屋', '魚屋', 'パン屋', '肉屋'] },
    { name: '港町',     color: '#29a3c6', base: 260, shops: ['船具店', '灯台茶屋', '干物屋', '海鮮食堂'] },
    { name: '職人街',   color: '#8d6e63', base: 200, shops: ['鍛冶屋', '陶芸工房', '時計店', '家具工房'] },
    { name: '学園通り', color: '#5c6bc0', base: 320, shops: ['文具店', '古書店', '定食屋', '楽器店'] },
    { name: '温泉郷',   color: '#ec6f8e', base: 380, shops: ['湯宿', '土産物屋', '卓球場', '甘味処'] },
    { name: '摩天楼',   color: '#9c5fc4', base: 480, shops: ['ブティック', '宝石店', '高級ホテル', '展望レストラン'] },
    { name: '王宮前',   color: '#d4544a', base: 420, shops: ['美術館売店', '香水店', '劇場', '老舗菓子舗'] },
  ];
  const PRICE_SPREAD = [0.85, 0.95, 1.05, 1.15];

  function build() {
    const nodes = [];
    const byPos = {};
    function add(x, y) {
      const key = x + ',' + y;
      if (byPos[key] !== undefined) return byPos[key];
      const id = nodes.length;
      nodes.push({ id, x, y, z: 0, next: [], type: 'shop', area: null, mark: null, name: '' });
      byPos[key] = id;
      return id;
    }
    function link(a, b) {
      if (!nodes[a].next.includes(b)) nodes[a].next.push(b);
      if (!nodes[b].next.includes(a)) nodes[b].next.push(a);
    }

    // 外周（時計回り、(0,0)から）
    const ring = [];
    for (let x = 0; x < SIZE; x++) ring.push([x, 0]);
    for (let y = 1; y < SIZE; y++) ring.push([SIZE - 1, y]);
    for (let x = SIZE - 2; x >= 0; x--) ring.push([x, SIZE - 1]);
    for (let y = SIZE - 2; y >= 1; y--) ring.push([0, y]);
    const ringIds = ring.map(([x, y]) => add(x, y));
    ringIds.forEach((id, i) => link(id, ringIds[(i + 1) % ringIds.length]));

    // 十字の腕（外周の辺の中点 → 中心）
    const bank = add(C, C);
    const arms = [
      [[C, 0], [C, 1], [C, 2], [C, 3]],          // 北
      [[8, C], [7, C], [6, C], [5, C]],          // 東
      [[C, 8], [C, 7], [C, 6], [C, 5]],          // 南
      [[0, C], [1, C], [2, C], [3, C]],          // 西
    ];
    const armIds = arms.map(arm => {
      const ids = arm.map(([x, y]) => add(x, y));
      for (let i = 0; i < ids.length - 1; i++) link(ids[i], ids[i + 1]);
      link(ids[ids.length - 1], bank);
      return ids;
    });

    // 特殊マス
    const at = (x, y) => nodes[byPos[x + ',' + y]];
    const setType = (x, y, type, extra) => Object.assign(at(x, y), { type }, extra || {});
    setType(C, C, 'bank', { name: '銀行' });
    setType(C, 2, 'mark', { mark: 'spade', name: '♠' });
    setType(6, C, 'mark', { mark: 'heart', name: '♥' });
    setType(C, 6, 'mark', { mark: 'diamond', name: '♦' });
    setType(2, C, 'mark', { mark: 'club', name: '♣' });
    for (const [x, y] of [[C, 1], [7, C], [C, 7], [1, C]]) setType(x, y, 'chance', { name: 'チャンス' });
    setType(0, 0, 'exchange', { name: '証券所' });
    setType(8, 8, 'exchange', { name: '証券所' });
    setType(8, 0, 'casino', { name: 'カジノ' });
    setType(0, 8, 'casino', { name: 'カジノ' });

    // エリア割り当て
    const areas = AREAS.map((a, i) => ({ id: i, name: a.name, color: a.color, shopIds: [] }));
    const assign = (areaId, ids) => {
      ids.forEach((id, k) => {
        const n = nodes[id];
        n.area = areaId;
        n.name = AREAS[areaId].shops[k];
        n.basePrice = Math.round(AREAS[areaId].base * PRICE_SPREAD[k] / 10) * 10;
        areas[areaId].shopIds.push(id);
      });
    };
    // 中央広場: 銀行を囲む4店
    assign(0, armIds.map(ids => ids[3]));
    // 外周: 角を除いた28店を時計回りに4軒ずつ7エリアへ
    const outer = ringIds.filter(id => nodes[id].type === 'shop');
    const order = [1, 2, 3, 4, 5, 6, 7];
    const rot = outer.slice(2).concat(outer.slice(0, 2)); // 辺の中点がエリアの中ほどに来るようずらす
    order.forEach((areaId, i) => assign(areaId, rot.slice(i * 4, i * 4 + 4)));

    // 念のため全マス検証
    for (const n of nodes) {
      if (n.type === 'shop' && n.area === null) throw new Error('エリア未設定の店: ' + n.id);
      if (n.next.length < 2) throw new Error('行き止まり: ' + n.id);
    }
    return { size: SIZE, nodes, areas, bankId: bank };
  }

  return { build, AREAS, SIZE };
});
