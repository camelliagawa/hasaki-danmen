// 刃先断面ビューア・刃の反りビューア 共通の画面部品
//   グラフの表記（表示/非表示・文言・軸の数値・文字サイズ）、PNG/CSV/JSON の保存
(function (root) {
  'use strict';

  function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function safe(s) { return String(s).replace(/[\\/:*?"<>|]/g, '_'); }

  function saveBlob(name, blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // CSV（Excel で文字化けしないよう BOM 付き）
  function downloadCsv(name, text) { saveBlob(name, new Blob(['﻿' + text], { type: 'text/csv' })); }
  function downloadJson(name, data) { saveBlob(name, new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })); }

  // PNG保存（背景透明・2倍解像度）。グラフ部分のみ、画面上のグラフと同じ大きさで保存
  async function savePng(el, name) {
    const dataUrl = await Plotly.toImage(el, { format: 'png', scale: 2, width: el.clientWidth, height: el.clientHeight });
    saveBlob(safe(name) + '.png', await (await fetch(dataUrl)).blob());
  }

  // ---------- グラフの表記 ----------
  //   defs: { グラフ名: { 項目: {label, text?, show?, num?, axis?} } }
  //   text を持つ項目は文言を編集可、show を持つ項目は表示切替可、axis は軸の数値（空欄は自動）
  //   onChange: 設定が変わったときに呼ぶ（グラフの再描画）
  function createLabels(defs, storageKey, onChange) {
    const clone = o => JSON.parse(JSON.stringify(o));
    const labels = clone(defs);

    // 既定値に保存値を重ねる（未知の項目は無視、項目名 label は常に既定値）
    function merge(g, src) {
      for (const k in labels[g]) {
        const v = src && src[k];
        if (!v) continue;
        const ax = labels[g][k].axis;
        Object.assign(labels[g][k], v, { label: labels[g][k].label });
        if (ax) labels[g][k].axis = Object.assign({}, ax, v.axis);
      }
    }
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || '{}');
      for (const g in labels) merge(g, saved[g]);
    } catch (e) { /* 保存領域が使えない環境では既定値 */ }
    function save() { try { localStorage.setItem(storageKey, JSON.stringify(labels)); } catch (e) { /* 無視 */ } }

    const text = (g, k) => { const it = labels[g][k]; return !it || it.show === false ? '' : it.text; };

    // 表記設定をレイアウトに反映
    function apply(g, layout) {
      const L = labels[g];
      const t = text(g, 'title');
      layout.title = t ? { text: t, x: 0.5, xanchor: 'center' } : undefined;
      layout.margin = Object.assign({}, layout.margin, { t: t ? 40 + L.font.num : 10 });
      layout.xaxis.title = { text: text(g, 'x') };
      layout.yaxis.title = { text: text(g, 'y') };
      layout.xaxis.showticklabels = layout.yaxis.showticklabels = L.tick.show !== false;
      // 文字を大きくしても軸の名前・目盛の数値が切れないよう余白を自動調整
      layout.xaxis.automargin = layout.yaxis.automargin = true;
      layout.showlegend = L.legend.show !== false;
      layout.font = { size: L.font.num };
      // 背景は透明（PNG保存時も透明。画面上はカードの白地が透ける）
      layout.paper_bgcolor = layout.plot_bgcolor = 'rgba(0,0,0,0)';
      // 軸の数値（空欄は自動）。対数軸の最小・最大は実数で指定（目盛間隔は対数軸では無視）
      for (const [k, axName] of [['xr', 'xaxis'], ['yr', 'yaxis']]) {
        const a = L[k] && L[k].axis, ax = layout[axName];
        if (!a || !ax) continue;
        const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : null; };
        const log = ax.type === 'log';
        const conv = v => v === null ? null : log ? (v > 0 ? Math.log10(v) : null) : v;
        const mn = conv(num(a.min)), mx = conv(num(a.max));
        if (mn !== null || mx !== null) {
          const cur = ax.range;
          if (mn !== null && mx !== null) ax.range = [mn, mx];
          else if (cur) ax.range = [mn !== null ? mn : cur[0], mx !== null ? mx : cur[1]];
          if (ax.range) ax.autorange = false;
        }
        const dt = num(a.dtick);
        if (dt && dt > 0 && !log) { ax.tickmode = 'linear'; ax.tick0 = 0; ax.dtick = dt; }
        const dg = num(a.digits);
        if (dg !== null && dg >= 0) ax.tickformat = log ? `.${Math.round(dg)}~f` : `.${Math.round(dg)}f`;
      }
      return layout;
    }

    // 表記欄（el）を描画
    function renderPanel(g, el) {
      el.innerHTML = Object.entries(labels[g]).map(([k, it]) => `
        <div class="ctrl" data-k="${k}">
          ${'show' in it ? `<input type="checkbox" class="lshow" ${it.show ? 'checked' : ''} title="表示する">` : '<span style="width:13px;display:inline-block"></span>'}
          <label style="min-width:150px">${esc(it.label)}</label>
          ${'text' in it ? `<input type="text" class="ltext" value="${esc(it.text)}" style="flex:1;min-width:160px">` : ''}
          ${'num' in it ? `<input type="number" class="lnum" value="${it.num}" min="6" max="40" step="1" style="width:60px"> px` : ''}
          ${'axis' in it ? [['min', '最小'], ['max', '最大'], ['dtick', '間隔'], ['digits', '小数桁']].map(([f, t]) =>
            `<span class="muted">${t}</span><input type="text" class="lax" data-f="${f}" value="${esc(it.axis[f])}" placeholder="自動" style="width:58px">`).join('') : ''}
        </div>`).join('') + '<div class="ctrl"><button class="small lreset">初期値に戻す</button><span class="muted">設定はこのブラウザに保存されます。軸の数値は空欄で自動（単位はグラフの軸と同じ）</span></div>';
      el.querySelectorAll('[data-k]').forEach(row => {
        const it = labels[g][row.dataset.k];
        const on = () => { save(); onChange(); };
        const cb = row.querySelector('.lshow'), tx = row.querySelector('.ltext'), nm = row.querySelector('.lnum');
        if (cb) cb.onchange = () => { it.show = cb.checked; on(); };
        if (tx) tx.oninput = () => { it.text = tx.value; on(); };
        if (nm) nm.onchange = () => { const v = parseFloat(nm.value); if (Number.isFinite(v)) { it.num = v; on(); } };
        row.querySelectorAll('.lax').forEach(inp => inp.onchange = () => { it.axis[inp.dataset.f] = inp.value.trim(); on(); });
      });
      el.querySelector('.lreset').onclick = () => {
        labels[g] = clone(defs[g]);
        save(); renderPanel(g, el); onChange();
      };
    }

    // 設定ファイルから読み込み（既定値に重ねる）
    function load(data) {
      if (!data) return;
      for (const g in labels) { labels[g] = clone(defs[g]); merge(g, data[g]); }
      save();
    }

    return { labels, text, apply, renderPanel, save, load };
  }

  root.HasakiUI = { esc, safe, saveBlob, downloadCsv, downloadJson, savePng, createLabels };
})(typeof globalThis !== 'undefined' ? globalThis : this);
