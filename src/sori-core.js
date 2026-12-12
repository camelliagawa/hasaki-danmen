// 刃の反りビューア: 計算ロジック（DOM非依存。Node.jsからもテスト可能）
//   刃の長さ方向に右面・左面を走査したデータから
//   A: 各面の形、B: 中心線（(右面+左面)/2）＝刃全体の反り、C: 厚み（右面−左面）を求める
//   読込・Z反転の判定・端（切っ先から触針が落ちる段差）の検出は HasakiCore（core.js）を使う
(function (root) {
  'use strict';
  const C = root.HasakiCore;

  // 片面を「高さ（上が正）」の配列に変換し、切っ先の端 yEnd を 0 とした位置 u（刃元側が負）に並べる
  //   f = {prof, invertZ, zOffset, reverseX}
  //   reverseX: 切っ先側から刃元側へ測定したデータ（段差が測定の始め側にある）
  function toFace(f, yEnd) {
    const { x, z } = f.prof;
    const us = [], hs = [];
    for (let i = 0; i < x.length; i++) {
      const u = f.reverseX ? yEnd - x[i] : x[i] - yEnd;
      if (u > 1e-9) continue;
      us.push(u); hs.push((f.invertZ ? -z[i] : z[i]) + (f.zOffset || 0));
    }
    if (f.reverseX) { us.reverse(); hs.reverse(); }
    return { x: Float64Array.from(us), z: Float64Array.from(hs) };
  }

  // 端の検出（触針が切っ先の端から落ちる段差）。刃先検出と同じ方法
  function detectEnd(f, angleDeg) {
    const { x, z } = f.prof;
    if (!f.reverseX) return C.detectTip(x, z, { angleDeg });
    const n = x.length;
    const rx = new Float64Array(n), rz = new Float64Array(n);
    for (let i = 0; i < n; i++) { rx[i] = -x[n - 1 - i]; rz[i] = z[n - 1 - i]; }
    const r = C.detectTip(rx, rz, { angleDeg });
    return { x: -r.x, found: r.found };
  }

  // セットの切っ先の端（両面のうち刃元側にある方にそろえる）
  function setEnd(R, L) {
    const fs = [R, L].filter(Boolean);
    if (!fs.length) return NaN;
    const rev = fs[0].reverseX;
    return rev ? Math.max(...fs.map(f => f.endX)) : Math.min(...fs.map(f => f.endX));
  }

  // 移動平均（幅 w 点、端は使える点だけで平均）。NaN は除外
  function smooth(v, w) {
    if (!(w > 1)) return v;
    const n = v.length, h = Math.floor(w / 2), out = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0, c = 0;
      for (let j = Math.max(0, i - h); j <= Math.min(n - 1, i + h); j++) if (Number.isFinite(v[j])) { s += v[j]; c++; }
      out[i] = c && Number.isFinite(v[i]) ? s / c : NaN;
    }
    return out;
  }

  // 直線（v ≈ a + b·u）。mode 'ls': 最小二乗、'ends': 両端（各端 endWin mm の平均）を結ぶ直線
  function fitLine(u, v, mode, endWin) {
    const ok = [];
    for (let i = 0; i < u.length; i++) if (Number.isFinite(v[i])) ok.push(i);
    if (ok.length < 3) return null;
    if (mode === 'ends') {
      const u0 = u[ok[0]], u1 = u[ok[ok.length - 1]];
      const w = Math.min(endWin || 0, (u1 - u0) / 4);
      const avg = (lo, hi) => {
        let su = 0, sv = 0, c = 0;
        for (const i of ok) if (u[i] >= lo - 1e-9 && u[i] <= hi + 1e-9) { su += u[i]; sv += v[i]; c++; }
        return [su / c, sv / c];
      };
      const [pu, pv] = avg(u0, u0 + w), [qu, qv] = avg(u1 - w, u1);
      if (qu === pu) return null;
      const b = (qv - pv) / (qu - pu);
      return { a: pv - b * pu, b };
    }
    let n = 0, su = 0, sv = 0, suu = 0, suv = 0;
    for (const i of ok) { n++; su += u[i]; sv += v[i]; suu += u[i] * u[i]; suv += u[i] * v[i]; }
    const d = n * suu - su * su;
    if (!d) return null;
    const b = (n * suv - su * sv) / d;
    return { a: (sv - b * su) / n, b };
  }

  // 2次式 v ≈ c0 + c1·u + c2·u² の最小二乗（曲率半径の算出用）
  function fitQuad(u, v) {
    const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], r = [0, 0, 0];
    let n = 0;
    const um = u.length ? (u[0] + u[u.length - 1]) / 2 : 0;   // 中央を原点にして桁落ちを防ぐ
    for (let i = 0; i < u.length; i++) {
      if (!Number.isFinite(v[i])) continue;
      const t = u[i] - um, p = [1, t, t * t];
      for (let a = 0; a < 3; a++) { r[a] += p[a] * v[i]; for (let b = 0; b < 3; b++) M[a][b] += p[a] * p[b]; }
      n++;
    }
    if (n < 5) return null;
    // ガウスの消去法
    for (let c = 0; c < 3; c++) {
      let p = c;
      for (let k = c + 1; k < 3; k++) if (Math.abs(M[k][c]) > Math.abs(M[p][c])) p = k;
      [M[c], M[p]] = [M[p], M[c]]; [r[c], r[p]] = [r[p], r[c]];
      if (!M[c][c]) return null;
      for (let k = c + 1; k < 3; k++) {
        const f = M[k][c] / M[c][c];
        for (let b = c; b < 3; b++) M[k][b] -= f * M[c][b];
        r[k] -= f * r[c];
      }
    }
    const x = [0, 0, 0];
    for (let c = 2; c >= 0; c--) {
      let s = r[c];
      for (let b = c + 1; b < 3; b++) s -= M[c][b] * x[b];
      x[c] = s / M[c][c];
    }
    return { c2: x[2] };
  }

  // 直線からの偏差と指標
  //   pv: 最大−最小、max/min とその位置、sag: 絶対値が最大の偏差（符号付き。両端基準で「何µm反っているか」）
  //   radius: 2次近似の曲率半径 [mm]（正 = 中央が上に凸）、slope: 直線の傾き
  function deviation(u, v, mode, endWin) {
    const line = fitLine(u, v, mode, endWin);
    const dev = new Float64Array(u.length).fill(NaN);
    if (!line) return { dev, line: null };
    let mx = -Infinity, mn = Infinity, umx = NaN, umn = NaN;
    for (let i = 0; i < u.length; i++) {
      if (!Number.isFinite(v[i])) continue;
      const d = v[i] - (line.a + line.b * u[i]);
      dev[i] = d;
      if (d > mx) { mx = d; umx = u[i]; }
      if (d < mn) { mn = d; umn = u[i]; }
    }
    const q = fitQuad(u, v);
    const sag = Math.abs(mx) >= Math.abs(mn) ? { v: mx, u: umx } : { v: mn, u: umn };
    return {
      dev, line, slope: line.b, pv: mx - mn, max: mx, uMax: umx, min: mn, uMin: umn, sag: sag.v, uSag: sag.u,
      radius: q && q.c2 ? -1 / (2 * q.c2) : Infinity,
    };
  }

  // 解析区間 [-to, -from]（切っ先から from〜to mm）の共通格子で右面・左面・中心線・厚みを計算
  //   faces = {R, L}（toFace の結果、片面のみも可）
  //   opts = {from, to, pitch, smooth[mm], mode, endWin}
  function analyze(faces, opts) {
    const { R, L } = faces;
    const fs = [R, L].filter(p => p && p.x.length > 1);
    if (!fs.length) return null;
    const pitch = opts.pitch > 0 ? opts.pitch : 0.1;
    // 両面がそろう範囲（u の最小は各面の始まりの大きい方）
    const uStart = Math.max(...fs.map(p => p.x[0]));
    const uEnd = Math.min(...fs.map(p => p.x[p.x.length - 1]));
    const hi = Math.min(-(opts.from || 0), uEnd);
    const lo = Math.max(opts.to > 0 ? -opts.to : -Infinity, uStart);
    if (!(hi - lo > pitch * 4)) return null;
    const n = Math.floor((hi - lo) / pitch + 1e-9) + 1;
    const u = new Float64Array(n);
    for (let i = 0; i < n; i++) u[i] = hi - (n - 1 - i) * pitch;
    const w = Math.round((opts.smooth || 0) / pitch) | 1;
    const samp = p => p ? smooth(u.map(t => C.interp(p.x, p.z, t)), w) : null;
    const hR = samp(R), hL = samp(L);
    const out = { u, R: hR, L: hL, from: -hi, to: -lo };
    const dv = v => v && deviation(u, v, opts.mode, opts.endWin);
    out.devR = dv(hR); out.devL = dv(hL);
    if (hR && hL) {
      const mid = u.map((_, i) => (hR[i] + hL[i]) / 2);
      const th = u.map((_, i) => hR[i] - hL[i]);
      out.mid = mid; out.thick = th;
      out.devM = dv(mid);
      let s = 0, c = 0, tmin = Infinity, tmax = -Infinity;
      for (const t of th) if (Number.isFinite(t)) { s += t; c++; tmin = Math.min(tmin, t); tmax = Math.max(tmax, t); }
      out.thickStat = { mean: s / c, min: tmin, max: tmax, heel: th[0], tip: th[n - 1] };
    }
    return out;
  }

  // 解析区間に入る最大の長さ（切っ先から）
  const faceLen = p => p && p.x.length ? -p.x[0] : 0;

  root.SoriCore = { toFace, detectEnd, setEnd, smooth, fitLine, fitQuad, deviation, analyze, faceLen };
})(typeof globalThis !== 'undefined' ? globalThis : this);
