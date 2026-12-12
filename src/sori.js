// 刃の反りビューア: 画面処理
(function () {
  'use strict';
  const C = window.HasakiCore, S = window.SoriCore, UI = window.HasakiUI;
  const $ = id => document.getElementById(id);
  const esc = UI.esc;
  const COLORS = ['#2563eb', '#dc2626', '#16a34a', '#9333ea', '#ea580c', '#0891b2', '#ca8a04', '#db2777', '#4b5563', '#65a30d'];
  const SIDE_JP = { R: '右面', L: '左面' };
  const DEFAULT_SETS = ['反りあり', '反りなし'];   // 既定のセット名（1つ目は破線）
  const DASHES = [['solid', '実線'], ['dash', '破線'], ['dot', '点線'], ['dashdot', '一点鎖線']];

  const state = {
    sets: [],             // {id, name, color, dash, visible, R: file|null, L: file|null, faces, an}
    selectedId: null,     // 生データ確認グラフに表示するファイル
    nextId: 1,
    pickTarget: null,     // クリックでファイル選択したときの投入先 {setId, side}
    overlay: false,       // 測定データのグラフでセットを重ね合わせる
  };

  function addSet(name) {
    const used = new Set(state.sets.map(s => s.color));
    const color = COLORS.find(c => !used.has(c)) || COLORS[state.sets.length % COLORS.length];
    const set = { id: state.nextId++, name: name || `セット${state.sets.length + 1}`, color, visible: true, R: null, L: null,
      dash: name === DEFAULT_SETS[0] ? 'dash' : 'solid' };
    state.sets.push(set);
    return set;
  }
  addSet(DEFAULT_SETS[0]);
  addSet(DEFAULT_SETS[1]);

  const allFiles = () => state.sets.flatMap(s => [s.R, s.L].filter(Boolean));
  const findFile = id => allFiles().find(f => f.id === id);
  const setOf = f => state.sets.find(s => s.R === f || s.L === f);
  const firstFileId = () => (allFiles()[0] || {}).id ?? null;

  // ---------- 読込 ----------

  async function readFile(f) {
    const prof = C.parseProfile(C.decodeText(await f.arrayBuffer()));
    const g = C.guessSideAndKey(f.name, prof.meta);
    const t = Date.parse(prof.meta.DateTime || '');
    const file = { id: state.nextId++, name: f.name, prof, key: g.key, side: g.side, reverseX: false, time: Number.isFinite(t) ? t : null };
    Object.assign(file, C.guessZ(g.side, prof.meta));
    detect(file);
    return file;
  }

  async function readAll(fileList) {
    const out = [], errors = [];
    for (const f of fileList) {
      try { out.push(await readFile(f)); } catch (e) { errors.push(`${f.name}: ${e.message}`); }
    }
    if (errors.length) alert('読み込めなかったファイルがあります\n' + errors.join('\n'));
    return out;
  }

  function place(set, side, file) {
    file.side = side;
    Object.assign(file, C.guessZ(side, file.prof.meta));
    set[side] = file;
    state.selectedId = file.id;
  }

  function placeAnywhere(f) {
    const set = state.sets.find(s => !s[f.side]) || addSet();
    place(set, f.side, f);
  }

  // 投入先の決定（刃先断面ビューアと同じ）
  //   target.side あり: その枠へ（1ファイルのみ）、target.setId のみ: そのセットへ右左を自動振り分け
  //   target なし（枠の外）: 測定日時→ファイル名順に、空いているセットへ順に詰める
  async function loadFiles(fileList, target) {
    const files = await readAll(fileList);
    if (!files.length) return;
    const set = target && state.sets.find(s => s.id === target.setId);
    if (set && target.side && files.length === 1) {
      place(set, target.side, files[0]);
    } else if (set) {
      const used = new Set();
      for (const f of files) {
        const other = f.side === 'R' ? 'L' : 'R';
        const side = !used.has(f.side) ? f.side : !used.has(other) ? other : null;
        if (side) { used.add(side); place(set, side, f); } else placeAnywhere(f);
      }
    } else {
      files.sort((a, b) => (a.time ?? 0) - (b.time ?? 0) || a.name.localeCompare(b.name, 'ja', { numeric: true }));
      for (const f of files) placeAnywhere(f);
    }
    refreshAll();
  }

  function detect(file) {
    const r = S.detectEnd(file, parseFloat($('detAngle').value) || 40);
    file.endX = file.autoEndX = r.x;
    file.found = r.found;
  }

  // ---------- グラフの表記 ----------

  const axisItems = (y, yDtick) => ({
    legend: { label: '凡例', show: true },
    tick: { label: '目盛の数値', show: true },
    xr: { label: 'X軸の数値', axis: { min: '', max: '', dtick: '', digits: '' } },
    yr: { label: 'Y軸の数値', axis: { min: '', max: '', dtick: yDtick || '', digits: '' } },
    font: { label: '文字サイズ', num: 18 },
  });
  const LABEL_DEFS = {
    bend: Object.assign({
      title: { label: 'タイトル', show: false, text: '刃全体の反り（中心線）' },
      x: { label: 'X軸の名前', show: true, text: 'Distance from tip end / mm' },
      y: { label: 'Y軸の名前', show: true, text: 'Bend / µm' },
      mark: { label: '反り量の位置の印', show: true },
    }, axisItems()),
    faces: Object.assign({
      title: { label: 'タイトル', show: false, text: '各面の形' },
      x: { label: 'X軸の名前', show: true, text: 'Distance from tip end / mm' },
      y: { label: 'Y軸の名前', show: true, text: 'Deviation / µm' },
    }, axisItems()),
    thickL: Object.assign({
      title: { label: 'タイトル', show: false, text: '厚み' },
      x: { label: 'X軸の名前', show: true, text: 'Distance from tip end / mm' },
      y: { label: 'Y軸の名前', show: true, text: 'Blade thickness / mm' },
    }, axisItems()),
    raw: Object.assign({
      title: { label: 'タイトル', show: false, text: '測定データ（両面）' },
      x: { label: 'X軸の名前', show: true, text: '刃渡り方向 / mm' },
      y: { label: 'Y軸の名前', show: true, text: '厚さ方向 / mm' },
    }, axisItems()),
    tdiff: Object.assign({
      title: { label: 'タイトル', show: false, text: '厚みの変化' },
      x: { label: 'X軸の名前', show: true, text: 'Distance from tip end / mm' },
      y: { label: 'Y軸の名前', show: true, text: 'Thickness change / µm' },
      series: { label: '凡例の文言（{セット名} {基準}）', text: '{セット名} − {基準}' },
    }, axisItems()),
  };
  const GROUPS = Object.keys(LABEL_DEFS);
  const LBL = UI.createLabels(LABEL_DEFS, 'hasaki-sori-labels', () => refreshPlots());
  const labels = LBL.labels;
  GROUPS.forEach(g => {
    LBL.renderPanel(g, $('lbl_' + g));
    $('lblBtn_' + g).onclick = () => { $('lbl_' + g).hidden = !$('lbl_' + g).hidden; };
  });

  // ---------- 計算 ----------

  const num = (id, def) => { const v = parseFloat($(id).value); return Number.isFinite(v) ? v : def; };

  function compute() {
    for (const s of state.sets) {
      const e = S.setEnd(s.R, s.L);
      s.end = e;
      // 右面・左面の測定方向が違うと位置がそろわないため、片面のみ使う
      const mixed = s.R && s.L && s.R.reverseX !== s.L.reverseX;
      s.faces = { R: s.R && S.toFace(s.R, e), L: s.L && !mixed ? S.toFace(s.L, e) : null };
      s.mixed = mixed;
    }
    const from = Math.max(0, num('rangeFrom', 0));
    let to = num('rangeTo', 0);
    if ($('commonRange').checked) {
      // 全セットにデータがある長さ
      const lens = state.sets.filter(s => s.visible && (s.faces.R || s.faces.L))
        .map(s => Math.min(...[s.faces.R, s.faces.L].filter(Boolean).map(S.faceLen)));
      if (lens.length) { const m = Math.min(...lens); to = to > 0 ? Math.min(to, m) : m; }
    }
    const opts = { from, to, pitch: 0.1, smooth: Math.max(0, num('smoothW', 0)), mode: $('lineMode').value, endWin: Math.max(0, num('endWin', 1)) };
    for (const s of state.sets) {
      // 測定ピッチ（ファイルの点間隔）を格子に使う
      const f = s.R || s.L;
      if (f) { const x = f.prof.x; opts.pitch = Math.max(0.001, (x[x.length - 1] - x[0]) / (x.length - 1)); }
      s.an = (s.faces.R || s.faces.L) ? S.analyze(s.faces, opts) : null;
    }
    return state.sets;
  }

  const shown = s => s.visible && s.an;
  const baseSet = () => state.sets.find(s => s.an && s.an.devM) || null;

  // ---------- 描画 ----------

  const plotCfg = { responsive: true, displaylogo: false, scrollZoom: true,
    toImageButtonOptions: { format: 'png', scale: 2 }, modeBarButtonsToRemove: ['select2d', 'lasso2d'] };

  function refreshAll() {
    compute();
    renderSets();
    renderFileList();
    renderRawShift();
    refreshPlots();
  }

  function refreshPlots() {
    compute();
    renderBend();
    renderFaces();
    renderThick();
    renderSummary();
    renderRawBoth();
    renderRaw();
  }

  const um = v => Array.from(v, t => Number.isFinite(t) ? t * 1000 : null);
  const lineOf = (s, extra) => Object.assign({ color: s.color, width: s.dash === 'solid' ? 2 : 2.5, dash: s.dash }, extra);

  // 色を白に近づける（左面用）
  function lighten(hex, t) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex);
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    const c = [n >> 16, (n >> 8) & 255, n & 255].map(v => Math.round(v + (255 - v) * t));
    return '#' + c.map(v => v.toString(16).padStart(2, '0')).join('');
  }

  function baseLayout() {
    return {
      margin: { l: 70, r: 20, t: 10, b: 50 },
      xaxis: { zeroline: false, exponentformat: 'none' },
      yaxis: { zeroline: true, zerolinecolor: '#999', exponentformat: 'none' },
      legend: { orientation: 'h', y: 1.02, yanchor: 'bottom', x: 0 },
      hovermode: 'closest',
    };
  }

  function emptyPlot(el, msg) {
    Plotly.purge(el);
    el.innerHTML = `<div class="empty">${msg}</div>`;
  }
  function draw(el, traces, g, layout) {
    if (el.querySelector('.empty')) el.innerHTML = '';
    Plotly.react(el, traces, LBL.apply(g, layout), plotCfg);
  }

  function renderBend() {
    const el = $('plotBend');
    const ss = state.sets.filter(s => shown(s) && s.an.devM);
    if (!ss.length) return emptyPlot(el, state.sets.some(shown) ? '右面と左面がそろったセットがありません' : 'ファイルを読み込むとここにグラフが表示されます');
    const traces = [];
    for (const s of ss) {
      const d = s.an.devM;
      traces.push({ type: 'scatter', mode: 'lines', x: Array.from(s.an.u), y: um(d.dev), name: s.name, legendgroup: String(s.id), line: lineOf(s),
        hovertemplate: `${esc(s.name)}<br>%{x:.1f} mm: %{y:.1f} µm<extra></extra>` });
      if (labels.bend.mark.show !== false && Number.isFinite(d.sag)) {
        traces.push({ type: 'scatter', mode: 'markers+text', x: [d.uSag], y: [d.sag * 1000], legendgroup: String(s.id), showlegend: false,
          marker: { color: s.color, size: 9, symbol: 'diamond' }, text: [`${(d.sag * 1000).toFixed(1)} µm`],
          textposition: d.sag >= 0 ? 'top center' : 'bottom center', textfont: { color: s.color },
          hovertemplate: `${esc(s.name)} 反り量 %{y:.1f} µm（%{x:.1f} mm）<extra></extra>` });
      }
    }
    draw(el, traces, 'bend', baseLayout());
  }

  function renderFaces() {
    const el = $('plotFaces');
    const sel = $('faceSel').value;
    const traces = [];
    for (const s of state.sets.filter(shown)) {
      for (const side of ['R', 'L']) {
        const d = s.an['dev' + side];
        if (!d || !sel.includes(side)) continue;
        traces.push({ type: 'scatter', mode: 'lines', x: Array.from(s.an.u), y: um(d.dev), name: `${s.name} ${SIDE_JP[side]}`,
          line: lineOf(s, side === 'L' && sel === 'RL' ? { color: lighten(s.color, 0.5) } : {}),
          hovertemplate: `${esc(s.name)} ${SIDE_JP[side]}<br>%{x:.1f} mm: %{y:.1f} µm<extra></extra>` });
      }
    }
    if (!traces.length) return emptyPlot(el, 'ファイルを読み込むとここにグラフが表示されます');
    draw(el, traces, 'faces', baseLayout());
  }

  function renderThick() {
    const el = $('plotThickL');
    const ss = state.sets.filter(s => shown(s) && s.an.thick);
    if (!ss.length) { $('tdiffCard').hidden = true; return emptyPlot(el, '右面と左面がそろったセットがありません'); }
    const lay = baseLayout();
    lay.yaxis.zeroline = false;
    draw(el, ss.map(s => ({ type: 'scatter', mode: 'lines', x: Array.from(s.an.u), y: Array.from(s.an.thick, v => Number.isFinite(v) ? v : null),
      name: s.name, line: lineOf(s), hovertemplate: `${esc(s.name)}<br>%{x:.1f} mm: %{y:.4f} mm<extra></extra>` })), 'thickL', lay);

    // 基準セットとの差
    const base = baseSet();
    const others = ss.filter(s => s !== base);
    $('tdiffCard').hidden = !base || !others.length;
    if ($('tdiffCard').hidden) return;
    const traces = others.map(s => {
      const ys = Array.from(s.an.u, (u, i) => {
        const v = (s.an.thick[i] - C.interp(base.an.u, base.an.thick, u)) * 1000;
        return Number.isFinite(v) ? v : null;
      });
      return { type: 'scatter', mode: 'lines', x: Array.from(s.an.u), y: ys, line: lineOf(s),
        name: labels.tdiff.series.text.replace(/\{セット名\}/g, s.name).replace(/\{基準\}/g, base.name),
        hovertemplate: `${esc(s.name)} − ${esc(base.name)}<br>%{x:.1f} mm: %{y:.1f} µm<extra></extra>` };
    });
    draw($('plotTDiff'), traces, 'tdiff', baseLayout());
  }

  // 両面の測定データ（高さ。左面は Z 反転後）。切っ先の端（段差）より先は除外
  function renderRawBoth() {
    const el = $('plotRawBoth');
    const byY = $('rawAxis').value === 'y';
    const overlay = state.overlay, level = overlay && $('rawLevel').checked;
    // 重ね合わせ: セットごとに中心線（片面のみはその面）の直線を基準にし、その高さ（と傾き）をそろえる
    const refLine = s => {
      const d = s.an && (s.an.devM || s.an.devR || s.an.devL);
      return d && d.line;
    };
    const items = [];
    for (const s of state.sets.filter(v => v.visible)) {
      const ln = overlay ? refLine(s) : null;
      for (const side of ['R', 'L']) {
        const p = s.faces && s.faces[side], f = s[side];
        if (!p || !p.x.length) continue;
        const u = s.an && s.an.u, anchor = $('rawAnchor').value;
        const ua = !u ? 0 : anchor === 'heel' ? u[0] : anchor === 'tip' ? u[u.length - 1] : (u[0] + u[u.length - 1]) / 2;
        const dz = s.rawDz || 0;
        const ys = Array.from(p.z, (z, i) => (!ln ? z : z - (level ? ln.a + ln.b * p.x[i] : ln.a + ln.b * ua)) + dz);
        items.push({ s, side, f, p, ys });
      }
    }
    // 縦軸を 0 から: 表示する全データの最小値を 0 にする（全セット共通のずらし量）
    let zmin = Infinity;
    for (const it of items) for (const v of it.ys) if (v < zmin) zmin = v;
    const traces = [];
    for (const { s, side, f, p, ys } of items) {
      {
        const xs = Array.from(p.x, u => byY ? (f.reverseX ? s.end - u : s.end + u) : u);
        traces.push({ type: 'scatter', mode: 'lines', x: xs, y: ys.map(v => v - zmin), name: `${s.name} ${SIDE_JP[side]}`,
          line: lineOf(s, side === 'L' ? { color: lighten(s.color, 0.45) } : {}),
          hovertemplate: `${esc(s.name)} ${SIDE_JP[side]}<br>%{x:.1f} mm: %{y:.4f} mm<extra></extra>` });
      }
    }
    if (!traces.length) return emptyPlot(el, 'ファイルを読み込むとここにグラフが表示されます');
    const lay = baseLayout();
    lay.yaxis.zeroline = false;
    lay.yaxis.rangemode = 'tozero';
    draw(el, traces, 'raw', lay);
  }

  // 測定データのグラフのセットごとの上下移動 [mm]
  function renderRawShift() {
    const el = $('rawShift');
    const ss = state.sets.filter(s => s.R || s.L);
    if (!ss.length) { el.innerHTML = ''; return; }
    el.innerHTML = '<div class="ctrl"><label>上下移動</label>' + ss.map(s => `
      <span class="swatch" style="background:${s.color}"></span><span>${esc(s.name)}</span>
      <button class="small" data-id="${s.id}" data-d="-1">−</button>
      <input type="number" data-id="${s.id}" step="0.01" value="${(s.rawDz || 0).toFixed(3)}" style="width:80px">
      <button class="small" data-id="${s.id}" data-d="1">＋</button><span class="muted">mm</span>`).join('') +
      '<label class="muted">刻み</label><select id="rawShiftStep"><option value="0.001">0.001</option><option value="0.01" selected>0.01</option><option value="0.1">0.1</option></select><span class="muted">mm</span><button class="small" id="rawShiftReset">0に戻す</button></div>';
    const step = () => parseFloat($('rawShiftStep').value);
    const sync = () => el.querySelectorAll('input[data-id]').forEach(inp => { const s = state.sets.find(v => v.id === +inp.dataset.id); inp.value = (s.rawDz || 0).toFixed(3); });
    el.querySelectorAll('input[data-id]').forEach(inp => inp.onchange = () => {
      const s = state.sets.find(v => v.id === +inp.dataset.id), v = parseFloat(inp.value);
      if (s && Number.isFinite(v)) { s.rawDz = v; renderRawBoth(); }
    });
    el.querySelectorAll('button[data-d]').forEach(b => b.onclick = () => {
      const s = state.sets.find(v => v.id === +b.dataset.id);
      s.rawDz = Math.round(((s.rawDz || 0) + step() * +b.dataset.d) * 1e6) / 1e6;
      sync(); renderRawBoth();
    });
    $('rawShiftReset').onclick = () => { ss.forEach(s => { s.rawDz = 0; }); sync(); renderRawBoth(); };
  }

  // ---------- 一覧（行 = 指標、列 = セット）----------

  const f1 = v => Number.isFinite(v) ? v.toFixed(1) : '—';
  const sgn = (v, k) => Number.isFinite(v) ? (v > 0 ? '+' : '') + v.toFixed(k) : '—';
  const radiusM = d => d && Number.isFinite(d.radius) ? (d.radius / 1000).toFixed(2) : '—';

  // [見出し, 値(s), 差の計算に使う数値(s)|null]
  function summaryRows() {
    const dv = (k, f) => s => s.an[k] ? f(s.an[k]) : NaN;
    const ts = k => s => s.an.thickStat ? s.an.thickStat[k] : NaN;
    return [
      { h: '解析区間 [mm]（切っ先の端から）', v: s => `${s.an.from.toFixed(1)}〜${s.an.to.toFixed(1)}` },
      { h: 'B 中心線 反り量 [µm]', n: dv('devM', d => d.sag * 1000), k: 1, sign: true, diff: true },
      { h: 'B 　〃 位置 [mm]', n: dv('devM', d => d.uSag), k: 1 },
      { h: 'B 中心線 PV [µm]', n: dv('devM', d => d.pv * 1000), k: 1, diff: true },
      { h: 'B 中心線 曲率半径 [m]', v: s => radiusM(s.an.devM) },
      { h: 'B 中心線の傾き [µm/mm]（置き方）', n: dv('devM', d => d.slope * 1000), k: 2, sign: true },
      { h: 'A 右面 反り量 [µm]', n: dv('devR', d => d.sag * 1000), k: 1, sign: true, diff: true },
      { h: 'A 右面 PV [µm]', n: dv('devR', d => d.pv * 1000), k: 1 },
      { h: 'A 右面 曲率半径 [m]', v: s => radiusM(s.an.devR) },
      { h: 'A 左面 反り量 [µm]', n: dv('devL', d => d.sag * 1000), k: 1, sign: true, diff: true },
      { h: 'A 左面 PV [µm]', n: dv('devL', d => d.pv * 1000), k: 1 },
      { h: 'A 左面 曲率半径 [m]', v: s => radiusM(s.an.devL) },
      { h: 'C 厚み 刃元側 [mm]', n: ts('heel'), k: 4, diff: true },
      { h: 'C 厚み 切っ先側 [mm]', n: ts('tip'), k: 4, diff: true },
      { h: 'C 厚み 平均 [mm]', n: ts('mean'), k: 4, diff: true },
      { h: 'C 厚み 最小〜最大 [mm]', v: s => s.an.thickStat ? `${s.an.thickStat.min.toFixed(4)}〜${s.an.thickStat.max.toFixed(4)}` : '—' },
    ];
  }

  function cellText(r, s) {
    if (r.v) return r.v(s);
    const v = r.n(s);
    return r.sign ? sgn(v, r.k) : Number.isFinite(v) ? v.toFixed(r.k) : '—';
  }

  function renderSummary() {
    const el = $('summary');
    const ss = state.sets.filter(shown);
    if (!ss.length) { el.innerHTML = '<div class="muted">未読込</div>'; return; }
    const base = baseSet();
    const others = base ? ss.filter(s => s !== base && s.an.devM) : [];
    const sw = s => `<span class="swatch" style="background:${s.color}"></span> ${esc(s.name)}`;
    let h = '<table><tr><th></th>' + ss.map(s => `<th class="num">${sw(s)}</th>`).join('') +
      others.map(s => `<th class="num sub">差 ${esc(s.name)}<br>− ${esc(base.name)}</th>`).join('') + '</tr>';
    for (const r of summaryRows()) {
      h += `<tr><td>${esc(r.h)}</td>` + ss.map(s => `<td class="num">${cellText(r, s)}</td>`).join('') +
        others.map(s => {
          if (!r.diff) return '<td></td>';
          const d = r.n(s) - r.n(base);
          const k = r.k >= 4 ? 1 : r.k;
          const v = r.k >= 4 ? d * 1000 : d;   // 厚みの差は µm で表示
          return `<td class="num sub">${Number.isFinite(v) ? sgn(v, k) + (r.k >= 4 ? ' µm' : '') : '—'}</td>`;
        }).join('') + '</tr>';
    }
    el.innerHTML = h + '</table>';
  }

  // ---------- 生データ確認 ----------

  function renderRaw() {
    const el = $('plotRaw');
    const f = findFile(state.selectedId);
    if (!f) { Plotly.purge(el); $('rawInfo').textContent = '「切っ先の端の位置の調整」欄の「確認」を押すと表示。グラフ上をクリックするとその位置を切っ先の端に設定します。'; return; }
    const s = setOf(f);
    const { x, z } = f.prof;
    const h = Array.from(z, v => (f.invertZ ? -v : v) + (f.zOffset || 0));
    const he = C.interp(x, Float64Array.from(h), f.endX);
    $('rawInfo').textContent = `${s.name} ${SIDE_JP[f.side]}（${f.name}）切っ先の端 Y = ${f.endX.toFixed(3)} mm ／ グラフをクリックでその位置を端に設定。灰色の帯は解析区間`;
    const shapes = [{ type: 'line', x0: f.endX, x1: f.endX, yref: 'paper', y0: 0, y1: 1, line: { color: '#dc2626', width: 1, dash: 'dot' } }];
    if (s.an) {
      const dir = f.reverseX ? 1 : -1;
      const a = s.end + dir * s.an.from, b = s.end + dir * s.an.to;
      shapes.push({ type: 'rect', x0: Math.min(a, b), x1: Math.max(a, b), yref: 'paper', y0: 0, y1: 1, fillcolor: 'rgba(100,116,139,.12)', line: { width: 0 }, layer: 'below' });
    }
    Plotly.react(el, [
      { type: 'scatter', mode: 'lines', x: Array.from(x), y: h, name: '生データ（高さ）', line: { color: '#374151', width: 1 },
        hovertemplate: 'Y=%{x:.2f}<br>Z=%{y:.4f}<extra></extra>' },
      { type: 'scatter', mode: 'markers', x: [f.endX], y: [he], name: '切っ先の端', marker: { color: '#dc2626', size: 10, symbol: 'x' } },
      { type: 'scatter', mode: 'markers', x: [f.autoEndX], y: [C.interp(x, Float64Array.from(h), f.autoEndX)], name: '自動検出', marker: { color: '#2563eb', size: 9, symbol: 'circle-open' } },
    ], {
      margin: { l: 80, r: 20, t: 10, b: 50 },
      xaxis: { title: { text: '測定 Y [mm]' }, exponentformat: 'none' },
      yaxis: { title: { text: '高さ Z [mm]（上が正）' }, exponentformat: 'none' },
      shapes, hovermode: 'x', showlegend: true, legend: { orientation: 'h', y: 1.02, yanchor: 'bottom', x: 0 },
    }, plotCfg);
    if (!el._clickBound) {
      el._clickBound = true;
      el.on('plotly_click', ev => {
        const cur = findFile(state.selectedId);
        if (cur && ev.points && ev.points.length) setEnd(cur, ev.points[0].x);
      });
    }
  }

  // ---------- セット・ファイルの欄 ----------

  function fmtTime(f) { return f.prof.meta.DateTime ? esc(f.prof.meta.DateTime) : ''; }

  function setWarn(s) {
    const w = [];
    if (s.R && s.L && s.R.key !== s.L.key) w.push(`右面と左面のファイル名が異なります（${esc(s.R.key)} / ${esc(s.L.key)}）`);
    for (const f of [s.R, s.L]) if (f && f.prof.meta.TraverseDevice === 'X') w.push(`${esc(f.name)} は断面方向（X）の測定ファイルのようです。刃先断面ビューアで開いてください。`);
    if (s.mixed) w.push('右面と左面で「切っ先→刃元」の設定が違うため、左面を使っていません。');
    const t = s.an && s.an.thickStat;
    if (t && !(t.mean > 0 && t.mean < 10)) w.push(`厚みが ${t.mean.toFixed(3)} mm と不自然です。「切っ先の端の位置の調整」欄の Z反転・Z補正 を確認してください。`);
    return w.map(m => `<div class="warn" style="color:var(--warn);font-size:12px">${m}</div>`).join('');
  }

  function renderSets() {
    const el = $('setList');
    el.innerHTML = state.sets.map(s => {
      const slot = side => {
        const f = s[side];
        return `<div class="slot ${f ? 'filled' : ''}" data-set="${s.id}" data-side="${side}" title="クリックでファイル選択／ドロップで入れ替え">
          <b>${SIDE_JP[side]}${f ? '<button class="small clr" title="このファイルを外す">×</button>' : ''}</b>${f ? `${esc(f.name)}<div class="muted">${fmtTime(f)}</div>` : '<span class="empty-msg">ここにドロップ<br>またはクリック</span>'}</div>`;
      };
      return `<div class="set" data-set="${s.id}" style="--c:${s.color}">
        <div class="head">
          <input type="checkbox" class="vis" ${s.visible ? 'checked' : ''} title="表示">
          <input type="color" class="col" value="${s.color}" style="width:26px;height:20px;padding:0;border:none" title="色">
          <select class="dash" title="線の種類">${DASHES.map(([v, t]) => `<option value="${v}" ${s.dash === v ? 'selected' : ''}>${t}</option>`).join('')}</select>
          <input type="text" class="name" value="${esc(s.name)}" title="セット名（凡例に表示）">
          <button class="small" data-act="swap" title="右面と左面を入れ替え">左右入替</button>
          ${state.sets.indexOf(s) > 0 ? '<button class="small" data-act="up" title="ファイルを上のセットと入れ替え。セット名・色はそのまま">⇅上と入替</button>' : ''}
          <button class="small" data-act="clear" title="ファイルを外して枠を空にする（枠は残る）">空にする</button>
          ${state.sets.length > 2 ? '<button class="small" data-act="del" title="このセットの枠ごと削除">セット削除</button>' : ''}
        </div>
        <div class="slots">${slot('R')}${slot('L')}</div>${setWarn(s)}
      </div>`;
    }).join('');

    el.querySelectorAll('.set').forEach(div => {
      const s = state.sets.find(v => v.id === +div.dataset.set);
      div.querySelector('.vis').onchange = e => { s.visible = e.target.checked; refreshAll(); };
      div.querySelector('.dash').onchange = e => { s.dash = e.target.value; refreshPlots(); };
      div.querySelector('.col').oninput = e => { s.color = e.target.value; div.style.setProperty('--c', s.color); refreshPlots(); };
      div.querySelector('.name').onchange = e => { s.name = e.target.value.trim() || s.name; refreshAll(); };
      div.querySelectorAll('button[data-act]').forEach(b => b.onclick = () => {
        const i = state.sets.indexOf(s);
        if (b.dataset.act === 'swap') {
          const r = s.R, l = s.L;
          s.R = s.L = null;
          if (l) place(s, 'R', l);
          if (r) place(s, 'L', r);
        } else if (b.dataset.act === 'up' && i > 0) {
          const o = state.sets[i - 1];
          for (const k of ['R', 'L', 'rawDz']) [o[k], s[k]] = [s[k], o[k]];
        } else if (b.dataset.act === 'clear') {
          s.R = s.L = null; s.rawDz = 0;
        } else if (b.dataset.act === 'del') {
          if ((s.R || s.L) && !confirm(`「${s.name}」を削除しますか？`)) return;
          state.sets.splice(i, 1);
        }
        if (!findFile(state.selectedId)) state.selectedId = firstFileId();
        refreshAll();
      });
      div.querySelectorAll('.slot .clr').forEach(b => b.onclick = e => {
        e.stopPropagation();
        s[b.closest('.slot').dataset.side] = null;
        if (!findFile(state.selectedId)) state.selectedId = firstFileId();
        refreshAll();
      });
      div.querySelectorAll('.slot').forEach(sl => sl.onclick = () => {
        state.pickTarget = { setId: s.id, side: sl.dataset.side };
        $('fileInput').click();
      });
    });
  }

  function renderFileList() {
    const el = $('fileList');
    const rows = state.sets.flatMap(s => ['R', 'L'].filter(side => s[side]).map(side => ({ s, f: s[side] })));
    if (!rows.length) { el.innerHTML = '<div class="muted">未読込</div>'; return; }
    el.innerHTML = rows.map(({ s, f }) => `
      <div class="file ${f.id === state.selectedId ? 'sel' : ''}" data-id="${f.id}" style="border-left:5px solid ${s.color}">
        <div class="row"><span class="name">${esc(s.name)} ${SIDE_JP[f.side]}</span><span class="muted">${esc(f.name)}</span><span style="flex:1"></span>
          <button class="small" data-act="sel">確認</button><button class="small" data-act="del">外す</button></div>
        <div class="row">
          <label class="muted">端Y</label>
          <button class="small" data-act="minus">−</button>
          <input type="number" class="tip" step="0.01" value="${f.endX.toFixed(3)}">
          <button class="small" data-act="plus">＋</button> <span class="muted">mm</span>
          <button class="small" data-act="auto">自動</button>
          <label class="muted"><input type="checkbox" class="inv" ${f.invertZ ? 'checked' : ''}>Z反転</label>
          <label class="muted" title="切っ先側から刃元側へ測定したデータ（段差が測定の始め側にある）の場合にチェック"><input type="checkbox" class="rev" ${f.reverseX ? 'checked' : ''}>切っ先→刃元</label>
          <label class="muted" title="上下面の間隔（厚み）を正しくするためのZ補正。逆向き触針で座標系が反転されずに保存されたファイルは自動で ${C.REVERSE_Z_OFFSET} mm">Z補正</label>
          <input type="number" class="zoff" step="0.001" value="${(f.zOffset || 0).toFixed(3)}" style="width:80px"><span class="muted">mm</span>
        </div>
        <div class="muted">${f.endX === f.autoEndX ? '自動検出値' : `手動調整（自動: ${f.autoEndX.toFixed(3)}）`}
          ／ ${f.prof.x.length.toLocaleString()} 点, Y ${f.prof.x[0].toFixed(2)}〜${f.prof.x[f.prof.x.length - 1].toFixed(2)} mm</div>
        ${f.found ? '' : '<div class="warn">切っ先の端の段差が見つからず、データの終わりを端にしています。必要なら手動で調整してください。</div>'}
      </div>`).join('');

    el.querySelectorAll('.file').forEach(div => {
      const f = findFile(+div.dataset.id);
      const q = s => div.querySelector(s);
      q('.inv').onchange = e => { f.invertZ = e.target.checked; refreshAll(); };
      q('.zoff').onchange = e => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) { f.zOffset = v; refreshAll(); } };
      q('.rev').onchange = e => { f.reverseX = e.target.checked; detect(f); refreshAll(); };
      q('.tip').onchange = e => { const v = parseFloat(e.target.value); if (Number.isFinite(v)) setEnd(f, v); };
      div.querySelectorAll('button[data-act]').forEach(b => b.onclick = () => {
        const step = parseFloat($('nudgeStep').value);
        switch (b.dataset.act) {
          case 'sel': state.selectedId = f.id; refreshAll(); break;
          case 'del': setOf(f)[f.side] = null; if (state.selectedId === f.id) state.selectedId = firstFileId(); refreshAll(); break;
          case 'minus': setEnd(f, f.endX - step); break;
          case 'plus': setEnd(f, f.endX + step); break;
          case 'auto': detect(f); refreshAll(); break;
        }
      });
    });
  }

  function setEnd(f, v) {
    const x = f.prof.x;
    f.endX = Math.min(Math.max(v, x[0]), x[x.length - 1]);
    state.selectedId = f.id;
    refreshAll();
  }

  // ---------- 出力 ----------

  function baseName() {
    const f = allFiles()[0];
    return UI.safe((f ? f.key + '_' : '') + state.sets.filter(s => s.visible && (s.R || s.L)).map(s => s.name).join('_') || 'sori');
  }

  $('pngBend').onclick = () => UI.savePng($('plotBend'), baseName() + '_反り');
  $('pngFaces').onclick = () => UI.savePng($('plotFaces'), baseName() + '_各面');
  $('pngThickL').onclick = () => UI.savePng($('plotThickL'), baseName() + '_厚み');
  $('pngRawBoth').onclick = () => UI.savePng($('plotRawBoth'), baseName() + '_測定データ');
  $('pngTDiff').onclick = () => UI.savePng($('plotTDiff'), baseName() + '_厚み差');

  const csvCell = v => /[",\r\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v;

  $('csvSummary').onclick = () => {
    compute();
    const ss = state.sets.filter(shown);
    if (!ss.length) return alert('データがありません');
    const base = baseSet();
    const others = base ? ss.filter(s => s !== base && s.an.devM) : [];
    const rows = [['項目', ...ss.map(s => s.name), ...others.map(s => `差 ${s.name}−${base.name}`)]];
    for (const r of summaryRows()) {
      rows.push([r.h, ...ss.map(s => cellText(r, s).replace('—', '')), ...others.map(s => {
        if (!r.diff) return '';
        const d = r.n(s) - r.n(base);
        return Number.isFinite(d) ? (r.k >= 4 ? (d * 1000).toFixed(1) + ' µm' : d.toFixed(r.k)) : '';
      })]);
    }
    rows.push([], ['傾きの除き方', $('lineMode').selectedOptions[0].text], ['平滑化 [mm]', $('smoothW').value]);
    UI.downloadCsv(baseName() + '_反り一覧.csv', rows.map(r => r.map(csvCell).join(',')).join('\r\n'));
  };

  // 全セットを1ファイルに（切っ先の端からの位置を共通の列として横に並べる）
  $('csvData').onclick = () => {
    compute();
    const ss = state.sets.filter(shown);
    if (!ss.length) return alert('データがありません');
    const pitch = parseFloat($('csvPitch').value) || 0.1;
    const lo = Math.min(...ss.map(s => s.an.u[0])), hi = Math.max(...ss.map(s => s.an.u[s.an.u.length - 1]));
    const head = ['切っ先の端からの位置[mm]', ...ss.flatMap(s => [`${s.name} 中心線の反り[µm]`, `${s.name} 右面の形[µm]`, `${s.name} 左面の形[µm]`, `${s.name} 厚み[mm]`])];
    const lines = [head.map(csvCell).join(',')];
    const at = (s, arr, u, k) => {
      if (!arr) return '';
      const v = C.interp(s.an.u, arr, u) * k;
      return Number.isFinite(v) ? v.toFixed(k === 1 ? 6 : 3) : '';
    };
    const n = Math.floor((hi - lo) / pitch + 1e-9);
    for (let i = 0; i <= n; i++) {
      const u = lo + i * pitch;
      lines.push([u.toFixed(4), ...ss.flatMap(s => [at(s, s.an.devM && s.an.devM.dev, u, 1000), at(s, s.an.devR && s.an.devR.dev, u, 1000),
        at(s, s.an.devL && s.an.devL.dev, u, 1000), at(s, s.an.thick, u, 1)])].join(','));
    }
    UI.downloadCsv(baseName() + '_反りデータ.csv', lines.join('\r\n'));
  };

  // ---------- 設定ファイルの書き出し・読み込み ----------

  const DISPLAY_IDS = ['rangeFrom', 'rangeTo', 'commonRange', 'lineMode', 'endWin', 'smoothW', 'detAngle', 'nudgeStep', 'faceSel', 'rawAxis', 'rawLevel', 'rawAnchor', 'csvPitch'];

  function exportSettings() {
    const display = { rawOverlay: state.overlay };
    for (const id of DISPLAY_IDS) { const el = $(id); display[id] = el.type === 'checkbox' ? el.checked : el.value; }
    UI.downloadJson('刃の反りビューア_設定.json', {
      app: 'hasaki-sori', version: 1, saved: new Date().toISOString(), labels, display,
      sets: state.sets.map(s => ({ name: s.name, color: s.color, dash: s.dash, visible: s.visible })),
    });
  }

  async function importSettings(file) {
    let data;
    try { data = JSON.parse(await file.text()); } catch (e) { return alert('設定ファイルを読み込めませんでした: ' + e.message); }
    if (!data || data.app !== 'hasaki-sori') return alert('刃の反りビューアの設定ファイルではありません');
    if (data.labels) LBL.load(data.labels);
    GROUPS.forEach(g => LBL.renderPanel(g, $('lbl_' + g)));
    const d = data.display || {};
    for (const id of DISPLAY_IDS) {
      if (!(id in d)) continue;
      const el = $(id);
      if (el.type === 'checkbox') el.checked = !!d[id]; else el.value = d[id];
    }
    if (typeof d.rawOverlay === 'boolean') { state.overlay = d.rawOverlay; $('rawOverlay').classList.toggle('on', state.overlay); }
    (data.sets || []).forEach((v, i) => {
      const s = state.sets[i] || addSet(v.name);
      if (v.name) s.name = v.name;
      if (v.color) s.color = v.color;
      if (v.dash) s.dash = v.dash;
      if (typeof v.visible === 'boolean') s.visible = v.visible;
    });
    refreshAll();
  }

  $('exportSettings').onclick = exportSettings;
  $('importSettings').onclick = () => $('settingsInput').click();
  $('settingsInput').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importSettings(f); };

  // ---------- ドラッグ＆ドロップ ----------

  const fi = $('fileInput');
  fi.onchange = () => { const t = state.pickTarget; state.pickTarget = null; loadFiles([...fi.files], t); fi.value = ''; };

  function dropTarget(el) {
    const slot = el.closest && el.closest('.slot');
    if (slot) return { el: slot, setId: +slot.dataset.set, side: slot.dataset.side };
    const set = el.closest && el.closest('.set');
    if (set) return { el: set, setId: +set.dataset.set };
    return null;
  }
  let dragDepth = 0, overEl = null;
  function setOver(el) {
    if (overEl === el) return;
    if (overEl) overEl.classList.remove('over');
    overEl = el;
    if (overEl) overEl.classList.add('over');
  }
  window.addEventListener('dragenter', e => { e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
  window.addEventListener('dragleave', e => { e.preventDefault(); if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); setOver(null); } });
  window.addEventListener('dragover', e => { e.preventDefault(); const t = dropTarget(e.target); setOver(t ? t.el : null); });
  window.addEventListener('drop', e => {
    e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging'); setOver(null);
    if (!e.dataTransfer || !e.dataTransfer.files.length) return;
    const all = [...e.dataTransfer.files];
    all.filter(f => /\.json$/i.test(f.name)).forEach(importSettings);
    const data = all.filter(f => !/\.json$/i.test(f.name));
    if (data.length) loadFiles(data, dropTarget(e.target));
  });

  // ---------- その他のイベント ----------

  $('addSet').onclick = () => { addSet(); refreshAll(); };
  $('clearAll').onclick = () => {
    if (!confirm('読み込んだファイルを全て削除し、セットを初期状態に戻しますか？')) return;
    state.sets = []; DEFAULT_SETS.forEach(n => addSet(n)); state.selectedId = null; refreshAll();
  };
  $('redetectAll').onclick = () => { allFiles().forEach(detect); refreshAll(); };
  ['rangeFrom', 'rangeTo', 'commonRange', 'lineMode', 'endWin', 'smoothW'].forEach(id => $(id).onchange = refreshAll);
  $('faceSel').onchange = renderFaces;
  $('rawAxis').onchange = renderRawBoth;
  $('rawLevel').onchange = renderRawBoth;
  $('rawAnchor').onchange = renderRawBoth;
  function setOverlay(v) { state.overlay = !!v; $('rawOverlay').classList.toggle('on', state.overlay); renderRawBoth(); }
  $('rawOverlay').onclick = () => setOverlay(!state.overlay);

  refreshAll();
})();
