// src/ と vendor/ をまとめて単体HTML（オフライン動作）を生成する
//   使い方: node build.mjs  →  hasaki-danmen.html（刃先断面ビューア）, hasaki-sori.html（刃の反りビューア）
import { readFileSync, writeFileSync } from 'node:fs';

const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
const script = s => `<script>\n${s.replace(/<\/script/gi, '<\\/script')}\n</script>`;

// 最終更新日時（日本時間）を画面上部に表示
const buildDate = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Tokyo' }).slice(0, 16);

const pages = [
  { out: 'hasaki-danmen.html', html: './src/app.html', js: ['./src/core.js', './src/common.js', './src/app.js'] },
  { out: 'hasaki-sori.html', html: './src/sori.html', js: ['./src/core.js', './src/common.js', './src/sori-core.js', './src/sori.js'] },
];

const plotly = read('./vendor/plotly.min.js');
const css = read('./src/common.css');
for (const p of pages) {
  const html = read(p.html)
    .replace('__BUILD_DATE__', buildDate)
    .replace('<!-- INLINE_STYLE -->', () => `<style>\n${css}</style>`)
    .replace('<!-- INLINE_SCRIPTS -->', () => [script(plotly), ...p.js.map(f => script(read(f)))].join('\n'));
  writeFileSync(new URL('./' + p.out, import.meta.url), html);
  console.log(`${p.out} を生成しました`);
}
