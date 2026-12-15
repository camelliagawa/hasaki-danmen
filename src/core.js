// 刃先断面ツール: 計算ロジック（DOM非依存。Node.jsからもテスト可能）
(function (root) {
  'use strict';

  // ---------- ファイル読込 ----------

  // ArrayBuffer → 文字列（UTF-16 LE/BE・UTF-8 を BOM と NUL バイトの並びで判定）
  function decodeText(buf) {
    const b = new Uint8Array(buf);
    let enc = 'utf-8';
    if (b[0] === 0xff && b[1] === 0xfe) enc = 'utf-16le';
    else if (b[0] === 0xfe && b[1] === 0xff) enc = 'utf-16be';
    else if (b.length > 3 && b[1] === 0 && b[3] === 0) enc = 'utf-16le';
    else if (b.length > 3 && b[0] === 0 && b[2] === 0) enc = 'utf-16be';
    return new TextDecoder(enc).decode(b);
  }

  // Talysurf 形式テキスト（X<TAB>Z<TAB>キー<TAB>値…）を解析
  function parseProfile(text) {
    const lines = text.split(/\r?\n/);
    const xs = [], zs = [];
    const meta = {};
    for (const line of lines) {
      if (!line) continue;
      const p = line.split('\t');
      const x = parseFloat(p[0]), z = parseFloat(p[1]);
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      xs.push(x); zs.push(z);
      if (p.length > 3 && p[2] && p[2].trim()) {
        const key = p[2].trim();
        if (!(key in meta)) meta[key] = p.slice(3).map(s => s.trim()).filter(Boolean).join(' ');
      }
    }
    if (xs.length < 10) throw new Error('数値データ（X, Z）が見つかりません');
    let x = Float64Array.from(xs), z = Float64Array.from(zs);
    // X が減少方向に並んでいる場合は昇順に並べ替える
    if (x[0] > x[x.length - 1]) { x = x.reverse(); z = z.reverse(); }
    return { x, z, meta };
  }

  // Z の単位を推定: 1（mm）または 0.001（µm → mm に換算）
  //   去年までの書き出し（情報欄のない X/Z の2列だけのファイル）は Z が µm で保存されている。
  //   刃の断面で Z の変化幅が X の測定長の 20 倍を超えることはないので、それを超えれば µm とみなす
  function guessZScale(prof) {
    if (!prof || Object.keys(prof.meta || {}).length) return 1;
    const { x, z } = prof;
    let zmin = Infinity, zmax = -Infinity;
    for (let i = 0; i < z.length; i++) { if (z[i] < zmin) zmin = z[i]; if (z[i] > zmax) zmax = z[i]; }
    const xspan = Math.abs(x[x.length - 1] - x[0]);
    return xspan > 0 && zmax - zmin > 20 * xspan ? 0.001 : 1;
  }

  // ファイル名から 右/左 と 包丁名（ペアのキー）を推定
  // 例: no14_r50_001 → side 'R', key 'no14_50'
  function guessSideAndKey(filename, meta) {
    let base = filename.replace(/\.[^.]+$/, '');
    let side = null;
    const m = base.match(/(^|[_\-\s])([rRlL])(?=\d|[_\-\s]|$)/);
    if (m) {
      side = m[2].toUpperCase();
      base = base.slice(0, m.index) + m[1] + base.slice(m.index + m[0].length);
    }
    if (!side && meta) {
      if (meta.ContactDirection === 'ZNegative') side = 'R';
      else if (meta.ContactDirection === 'ZPositive') side = 'L';
    }
    const key = base.replace(/[_\-\s]\d{3,}(?=[_\-\s]|$)/g, '').replace(/[_\-\s]+$/, '').replace(/^[_\-\s]+/, '').replace(/__+/g, '_') || base;
    return { side: side || 'R', key };
  }

  // 逆向き触針（下から測定）の高さ補正量 [mm]
  //   上向き触針: Z = 軸位置Z + 11.375 + ゲージ値（全ファイルで一致）
  //   逆向き触針の真の高さ: 軸位置Z + 27.411 + ゲージ値（座標系が反転保存されたファイルから算出）
  //   座標系が反転されずに保存された逆向き触針ファイルは、この差を足すと上面と同じ座標系になる
  const REVERSE_Z_OFFSET = 16.036;

  // 座標系（CoordinateSystemToProfileTransformation の回転）が上下反転しているか
  function isFlipped(meta) {
    const t = meta && (meta.CoordinateSystemToProfileTransformation || meta.Met4CoordinateSystemToProfileTransformation);
    if (!t) return null;
    const v = t.split(',').map(parseFloat);
    if (v.length < 7 || v.some(n => !Number.isFinite(n))) return null;
    return Math.abs(v[3]) > 0.5;   // 回転成分 (x, y, z, w) の x≈1 → X軸まわり180°
  }

  // 高さ（上が正）への変換方法を推定: height = (invertZ ? -z : z) + zOffset
  function guessZ(side, meta) {
    const reverse = meta && (meta.StylusTipName === 'Reverse' || meta.GaugeBias === 'Reverse');
    const flip = isFlipped(meta);
    if (flip === true) return { invertZ: true, zOffset: 0 };
    if (flip === false) return { invertZ: false, zOffset: reverse ? REVERSE_Z_OFFSET : 0 };
    // 座標系情報がない場合
    if (meta && meta.ContactDirection === 'ZPositive') return { invertZ: true, zOffset: 0 };
    if (meta && meta.ContactDirection === 'ZNegative') return { invertZ: false, zOffset: 0 };
    return { invertZ: side === 'L', zOffset: 0 };
  }
  const guessInvertZ = (side, meta) => guessZ(side, meta).invertZ;

  // ---------- 刃先検出 ----------

  // 窓幅 w 点の最小二乗傾きを i=0..n-w で計算（累積和で O(n)）
  function windowSlopes(x, z, w) {
    const n = x.length;
    const x0 = x[0];
    const Sx = new Float64Array(n + 1), Sz = new Float64Array(n + 1);
    const Sxx = new Float64Array(n + 1), Sxz = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const xi = x[i] - x0, zi = z[i] - z[0];
      Sx[i + 1] = Sx[i] + xi; Sz[i + 1] = Sz[i] + zi;
      Sxx[i + 1] = Sxx[i] + xi * xi; Sxz[i + 1] = Sxz[i] + xi * zi;
    }
    const m = n - w;
    const s = new Float64Array(Math.max(m, 0));
    for (let i = 0; i < m; i++) {
      const sx = Sx[i + w] - Sx[i], sz = Sz[i + w] - Sz[i];
      const sxx = Sxx[i + w] - Sxx[i], sxz = Sxz[i + w] - Sxz[i];
      const d = w * sxx - sx * sx;
      s[i] = d !== 0 ? (w * sxz - sx * sz) / d : 0;
    }
    return s;
  }

  function median(arr) {
    const a = Array.from(arr).sort((p, q) => p - q);
    return a.length ? a[a.length >> 1] : 0;
  }

  // 刃先（触針が刃先から落ちる直前の角）の X を返す
  //   峰側から刃先側へ測定し、刃先を越えると傾きが急変する前提
  //   opts.window: 傾き計算の窓幅[mm], opts.angleDeg: 急変とみなす角度差[°]
  //   opts.minDrop: 落下とみなす最小の落ち込み量[mm]（0.1mm先で判定）
  function detectTip(x, z, opts) {
    opts = Object.assign({ window: 0.01, angleDeg: 40, minDrop: 0.02 }, opts);
    const n = x.length;
    const dx = (x[n - 1] - x[0]) / (n - 1);
    const w = Math.max(5, Math.round(opts.window / dx));
    const s = windowSlopes(x, z, w);
    if (s.length < 3 * w) return { x: x[n - 1], index: n - 1, found: false };

    // 基準傾き: 前半 60% の中央値
    const baseSample = [];
    const step = Math.max(1, Math.floor((s.length * 0.6) / 2000));
    for (let i = 0; i < s.length * 0.6; i += step) baseSample.push(s[i]);
    const base = Math.atan(median(baseSample));
    const thr = opts.angleDeg * Math.PI / 180;
    const dev = i => Math.abs(Math.atan(s[i]) - base);

    // 本当に落ちたか: 0.1mm 先で基準傾きの延長線から minDrop 以上離れていること
    //   （表面の小さな凸凹・ゴミ・傷は傾きが急でも数µmで元に戻るので除外される）
    const look = Math.max(w, Math.round(0.1 / dx));
    const tb = Math.tan(base);
    const dropped = i => {
      const j = Math.min(i + look, n - 1);
      return Math.abs(z[j] - (z[i] + tb * (x[j] - x[i]))) > opts.minDrop;
    };
    let hit = -1;
    for (let i = 0; i < s.length - w; i++) {
      // 窓の後ろ半分・1窓先も急変していれば「落下」と判定（ノイズ除け）
      if (dev(i) > thr && dev(Math.min(i + (w >> 1), s.length - 1)) > thr && dev(Math.min(i + w, s.length - 1)) > thr && dropped(i)) { hit = i; break; }
    }
    if (hit < 0) return { x: x[n - 1], index: n - 1, found: false };

    // 角の位置を精密化: 区間両端を結ぶ弦から最も離れた点（ニー検出）
    const a = Math.max(0, hit - 2 * w), b = Math.min(n - 1, hit + 2 * w);
    const ux = x[b] - x[a], uz = z[b] - z[a];
    const len = Math.hypot(ux, uz) || 1;
    let best = a, bestD = -1;
    for (let i = a; i <= b; i++) {
      const d = Math.abs((x[i] - x[a]) * uz - (z[i] - z[a]) * ux) / len;
      if (d > bestD) { bestD = d; best = i; }
    }
    return { x: x[best], index: best, found: true };
  }

  // ---------- 断面の合成 ----------

  function lowerBound(arr, v) {
    let lo = 0, hi = arr.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < v) lo = mid + 1; else hi = mid; }
    return lo;
  }

  // 単調増加の x に対する線形補間（範囲外は NaN）
  function interp(x, z, v) {
    const n = x.length;
    if (!n || v < x[0] || v > x[n - 1]) return NaN;
    const i = lowerBound(x, v);
    if (i === 0) return z[0];
    const t = (v - x[i - 1]) / (x[i] - x[i - 1]);
    return z[i - 1] + t * (z[i] - z[i - 1]);
  }

  // 片面プロファイルを「刃先=原点、刃先より先を削除、峰側が負のX」に変換
  //   invertZ: Z 符号反転, reverseX: 測定方向が刃先→峰の場合 true
  function alignSide(prof, tipX, invertZ, reverseX) {
    const { x, z } = prof;
    const zt = interp(x, z, tipX);
    const out = [];
    for (let i = 0; i < x.length; i++) {
      let u = x[i] - tipX;
      if (reverseX) u = -u;
      if (u > 0) continue;
      let v = z[i] - zt;
      if (invertZ) v = -v;
      out.push(u, v);
    }
    const m = out.length / 2;
    const ax = new Float64Array(m), az = new Float64Array(m);
    for (let i = 0; i < m; i++) { ax[i] = out[2 * i]; az[i] = out[2 * i + 1]; }
    if (reverseX) { ax.reverse(); az.reverse(); }
    return { x: ax, z: az };
  }

  // 右面・左面を測定座標の上下間隔を保ったまま合成（先端の厚みを保持）
  //   刃先X は両面のうち峰側にある方にそろえ、先端の上下中点を原点にする
  //   f = {prof, tipX, invertZ, zOffset, reverseX}
  function alignPair(fR, fL) {
    if (fR.reverseX !== fL.reverseX) return null;
    const rev = fR.reverseX;
    const x0 = rev ? Math.max(fR.tipX, fL.tipX) : Math.min(fR.tipX, fL.tipX);
    const h = (f, z) => (f.invertZ ? -z : z) + (f.zOffset || 0);
    const zs = f => h(f, interp(f.prof.x, f.prof.z, x0));
    const zc = (zs(fR) + zs(fL)) / 2;
    const one = f => {
      const { x, z } = f.prof;
      const out = [];
      for (let i = 0; i < x.length; i++) {
        const u = rev ? x0 - x[i] : x[i] - x0;
        if (u > 0) continue;
        out.push(u, h(f, z[i]) - zc);
      }
      const m = out.length / 2;
      const ax = new Float64Array(m), az = new Float64Array(m);
      for (let i = 0; i < m; i++) { ax[i] = out[2 * i]; az[i] = out[2 * i + 1]; }
      if (rev) { ax.reverse(); az.reverse(); }
      // 端点を x=0 にそろえる（補間で先端点を追加）
      if (m && ax[m - 1] < 0) {
        const zt = zs(f) - zc;
        const bx = new Float64Array(m + 1), bz = new Float64Array(m + 1);
        bx.set(ax); bz.set(az); bx[m] = 0; bz[m] = zt;
        return { x: bx, z: bz };
      }
      return { x: ax, z: az };
    };
    return { R: one(fR), L: one(fL) };
  }

  // 刃先から距離 [d0, d1] の区間で直線近似した傾き
  function fitSlope(p, d0, d1) {
    let n = 0, sx = 0, sz = 0, sxx = 0, sxz = 0;
    const i0 = lowerBound(p.x, -d1), i1 = lowerBound(p.x, -d0);
    for (let i = i0; i < i1 && i < p.x.length; i++) {
      const u = p.x[i], v = p.z[i];
      n++; sx += u; sz += v; sxx += u * u; sxz += u * v;
    }
    const d = n * sxx - sx * sx;
    return n > 2 && d !== 0 ? (n * sxz - sx * sz) / d : NaN;
  }

  function rotate(p, ang) {
    if (!ang) return p;
    const c = Math.cos(ang), s = Math.sin(ang);
    const n = p.x.length;
    const pts = new Array(n);
    for (let i = 0; i < n; i++) pts[i] = [p.x[i] * c - p.z[i] * s, p.x[i] * s + p.z[i] * c];
    pts.sort((a, b) => a[0] - b[0]);
    const x = new Float64Array(n), z = new Float64Array(n);
    for (let i = 0; i < n; i++) { x[i] = pts[i][0]; z[i] = pts[i][1]; }
    return { x, z };
  }

  // 右面(R)・左面(L)を合成。level: 中心線を水平にする近似区間 [mm]（0 で回転なし）
  function buildSection(R, L, level) {
    let ang = 0;
    if (level > 0 && R && L) {
      const sr = fitSlope(R, 0, level), sl = fitSlope(L, 0, level);
      if (Number.isFinite(sr) && Number.isFinite(sl)) ang = -(Math.atan(sr) + Math.atan(sl)) / 2;
    }
    return { R: R && rotate(R, ang), L: L && rotate(L, ang), angle: ang };
  }

  function shiftZ(p, dz) {
    if (!p || !dz) return p;
    const z = new Float64Array(p.z.length);
    for (let i = 0; i < z.length; i++) z[i] = p.z[i] + dz;
    return { x: p.x, z };
  }

  // sec を Z 方向に dz 移動したとき、刃先から [d0, d1] mm の区間で base と最もよく重なる dz（最小二乗）
  //   返り値 {dz, rms}: rms は移動後の残差 [mm]
  function matchZ(base, sec, d0, d1) {
    const diffs = [];
    const N = 1000;
    for (let i = 0; i <= N; i++) {
      const u = -(d0 + (d1 - d0) * i / N);
      for (const side of ['R', 'L']) {
        if (!base[side] || !sec[side]) continue;
        const v = interp(base[side].x, base[side].z, u) - interp(sec[side].x, sec[side].z, u);
        if (Number.isFinite(v)) diffs.push(v);
      }
    }
    if (!diffs.length) return { dz: NaN, rms: NaN };
    const dz = diffs.reduce((a, b) => a + b, 0) / diffs.length;
    const rms = Math.sqrt(diffs.reduce((a, b) => a + (b - dz) * (b - dz), 0) / diffs.length);
    return { dz, rms };
  }

  // matchZ に加えて傾き（原点まわりの回転）も合わせる。返り値 {angle[rad], dz, rms}
  //   微小回転では z' ≈ z + θ·x なので、差分 = dz + θ·x を最小二乗で求め、回転後に dz を再計算
  function matchZTilt(base, sec, d0, d1) {
    let n = 0, su = 0, sd = 0, suu = 0, sud = 0;
    const N = 1000;
    for (let i = 0; i <= N; i++) {
      const u = -(d0 + (d1 - d0) * i / N);
      for (const side of ['R', 'L']) {
        if (!base[side] || !sec[side]) continue;
        const v = interp(base[side].x, base[side].z, u) - interp(sec[side].x, sec[side].z, u);
        if (Number.isFinite(v)) { n++; su += u; sd += v; suu += u * u; sud += u * v; }
      }
    }
    const det = n * suu - su * su;
    if (n < 3 || !det) return Object.assign({ angle: 0 }, matchZ(base, sec, d0, d1));
    const angle = Math.atan((n * sud - su * sd) / det);
    const rs = { R: sec.R && rotate(sec.R, angle), L: sec.L && rotate(sec.L, angle) };
    return Object.assign({ angle }, matchZ(base, rs, d0, d1));
  }

  // 刃先から距離 d の厚み（右面Z − 左面Z）
  function thicknessAt(sec, d) {
    if (!sec.R || !sec.L) return NaN;
    // 回転補正で先端点がわずかに x=0 からずれても、先端（距離0付近）は端点の値を使う
    const at = (p, u) => {
      const last = p.x.length - 1;
      return u > p.x[last] && u - p.x[last] < 0.001 ? p.z[last] : interp(p.x, p.z, u);
    };
    return at(sec.R, -d) - at(sec.L, -d);
  }

  // 刃先から距離 d の厚みが t [mm] になるよう、右面を上・左面を下へ同じ量だけ離す（近づける）
  //   上下面の位置関係の情報がないファイル（去年までの形式など）で、実測した厚みに合わせるため
  function setThickness(sec, d, t) {
    if (!sec.R || !sec.L || !Number.isFinite(t)) return sec;
    const cur = thicknessAt(sec, d);
    if (!Number.isFinite(cur)) return sec;
    const h = (t - cur) / 2;
    return Object.assign({}, sec, { R: shiftZ(sec.R, h), L: shiftZ(sec.L, -h) });
  }

  // 0〜d 区間の直線近似による刃角（両面のなす角）[°]
  function includedAngle(sec, d) {
    if (!sec.R || !sec.L) return NaN;
    const sr = fitSlope(sec.R, 0, d), sl = fitSlope(sec.L, 0, d);
    return (Math.atan(sl) - Math.atan(sr)) * 180 / Math.PI;
  }

  // 表示用の間引き: 刃先近傍 (|x| <= keep) は全点、それ以外は最大 maxPts 点程度に
  function decimate(p, maxPts, keep) {
    const n = p.x.length;
    const stride = Math.max(1, Math.ceil(n / maxPts));
    const xs = [], zs = [];
    for (let i = 0; i < n; i++) {
      if (i % stride === 0 || i === n - 1 || p.x[i] >= -keep) { xs.push(p.x[i]); zs.push(p.z[i]); }
    }
    return { x: xs, z: zs };
  }

  root.HasakiCore = {
    decodeText, parseProfile, guessZScale, guessSideAndKey, guessInvertZ, guessZ, REVERSE_Z_OFFSET, detectTip,
    alignSide, alignPair, buildSection, shiftZ, matchZ, matchZTilt, rotate, thicknessAt, setThickness, includedAngle, interp, decimate, fitSlope,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
