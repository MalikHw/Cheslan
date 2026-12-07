
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const gen = path.join(root, 'src-tauri', 'gen', 'android');
const res = path.join(gen, 'app', 'src', 'main', 'res');

fs.cpSync(path.join(root, 'android-assets'), gen, { recursive: true });
fs.cpSync(path.join(root, 'src-tauri', 'icons', 'android'), res, { recursive: true });

const SPLASH_DP = 288;
const LOGO_FRACTION = 0.44;

const attrs = (src) => Object.fromEntries([...src.matchAll(/([\w:-]+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1], m[2]]));
const num = (v, d = 0) => (v == null || v === '' ? d : parseFloat(v));
const fmt = (n) => String(Math.round(n * 1000) / 1000);

function color(c) {
  if (c == null || c === 'none') return null;
  let m = /^#([0-9a-f]{3})$/i.exec(c);
  if (m) return '#' + [...m[1]].map((x) => x + x).join('').toUpperCase();
  m = /^#([0-9a-f]{6})$/i.exec(c);
  if (m) return '#' + m[1].toUpperCase();
  throw new Error(`unsupported color "${c}" in the icon (use #rgb / #rrggbb / none).`);
}

function shapeToPath(tag, a) {
  switch (tag) {
    case 'path': return a.d;
    case 'rect': {
      const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
      let rx = num(a.rx, num(a.ry)), ry = num(a.ry, rx);
      rx = Math.min(rx, w / 2); ry = Math.min(ry, h / 2);
      if (!rx || !ry) return `M${fmt(x)},${fmt(y)}h${fmt(w)}v${fmt(h)}h${fmt(-w)}z`;
      const arc = (ex, ey) => `A${fmt(rx)},${fmt(ry)} 0 0 1 ${fmt(ex)},${fmt(ey)}`;
      return `M${fmt(x + rx)},${fmt(y)}H${fmt(x + w - rx)}${arc(x + w, y + ry)}V${fmt(y + h - ry)}${arc(x + w - rx, y + h)}H${fmt(x + rx)}${arc(x, y + h - ry)}V${fmt(y + ry)}${arc(x + rx, y)}z`;
    }
    case 'circle':
    case 'ellipse': {
      const cx = num(a.cx), cy = num(a.cy);
      const rx = tag === 'circle' ? num(a.r) : num(a.rx), ry = tag === 'circle' ? num(a.r) : num(a.ry);
      return `M${fmt(cx - rx)},${fmt(cy)}A${fmt(rx)},${fmt(ry)} 0 1 0 ${fmt(cx + rx)},${fmt(cy)}A${fmt(rx)},${fmt(ry)} 0 1 0 ${fmt(cx - rx)},${fmt(cy)}z`;
    }
    case 'polygon':
    case 'polyline': {
      const n = (a.points || '').trim().split(/[\s,]+/).map(Number);
      if (n.length < 4 || n.length % 2 || n.some(Number.isNaN)) throw new Error(`Bad points on <${tag}>.`);
      let d = '';
      for (let i = 0; i < n.length; i += 2) d += `${i ? 'L' : 'M'}${fmt(n[i])},${fmt(n[i + 1])}`;
      return tag === 'polygon' ? d + 'z' : d;
    }
    case 'line': return `M${fmt(num(a.x1))},${fmt(num(a.y1))}L${fmt(num(a.x2))},${fmt(num(a.y2))}`;
    default: throw new Error(`Unsupported SVG element <${tag}>.`);
  }
}

const INHERITED = ['fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-opacity', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'opacity'];
const UNSUPPORTED_ATTR = ['transform', 'style', 'class', 'clip-path', 'mask', 'filter'];

function svgToVectorDrawable(svg) {
  svg = svg.replace(/<metadata[\s\S]*?<\/metadata>/g, '');
  const root = /<svg\b([^>]*)>/.exec(svg);
  if (!root) throw new Error('No <svg> element found.');
  const ra = attrs(root[1]);
  const vb = (ra.viewBox || '').trim().split(/[\s,]+/).map(Number);
  if (vb.length !== 4 || vb.some(Number.isNaN)) throw new Error('The icon needs a viewBox.');
  const [minX, minY, vw, vh] = vb;

  const paths = [];
  const stack = [{}];
  const tokens = svg.slice(root.index + root[0].length).matchAll(/<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>/g);
  for (const [, closing, tag, rest, selfClose] of tokens) {
    if (['title', 'desc', 'metadata', 'defs'].includes(tag)) { if (tag === 'defs') throw new Error('<defs> (gradients, clips, ...) is not supported in the icon.'); continue; }
    if (closing) { if (tag === 'g') stack.pop(); continue; }
    const a = attrs(rest);
    for (const k of UNSUPPORTED_ATTR) if (k in a) throw new Error(`Attribute "${k}" on <${tag}> is not supported in the icon.`);
    const inherited = { ...stack[stack.length - 1] };
    const own = { ...inherited };
    for (const k of INHERITED) if (k in a) own[k] = a[k];
    if (tag === 'g') { if (!selfClose) stack.push(own); continue; }
    const d = shapeToPath(tag, a);
    const fill = color('fill' in own ? own.fill : '#000000');
    const stroke = color(own.stroke);
    if (!fill && !stroke) continue;
    const op = num(own.opacity, 1);
    let x = `    <path\n        android:pathData="${d}"`;
    if (fill) {
      x += `\n        android:fillColor="${fill}"`;
      const fa = num(own['fill-opacity'], 1) * op;
      if (fa !== 1) x += `\n        android:fillAlpha="${fmt(fa)}"`;
      if (own['fill-rule'] === 'evenodd') x += '\n        android:fillType="evenOdd"';
    }
    if (stroke) {
      x += `\n        android:strokeColor="${stroke}"\n        android:strokeWidth="${fmt(num(own['stroke-width'], 1))}"`;
      const sa = num(own['stroke-opacity'], 1) * op;
      if (sa !== 1) x += `\n        android:strokeAlpha="${fmt(sa)}"`;
      if (own['stroke-linecap']) x += `\n        android:strokeLineCap="${own['stroke-linecap']}"`;
      if (own['stroke-linejoin']) x += `\n        android:strokeLineJoin="${own['stroke-linejoin']}"`;
    }
    paths.push(x + ' />');
  }
  if (!paths.length) throw new Error('The icon has no drawable shapes.');

  const canvas = Math.max(vw, vh) / LOGO_FRACTION; // logo sits centred inside a larger transparent canvas
  const tx = (canvas - vw) / 2 - minX, ty = (canvas - vh) / 2 - minY;
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- generated from assets/app-icon.svg by scripts/android-overlay.mjs. Do NOT edit -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="${SPLASH_DP}dp"
    android:height="${SPLASH_DP}dp"
    android:viewportWidth="${fmt(canvas)}"
    android:viewportHeight="${fmt(canvas)}">
  <group android:translateX="${fmt(tx)}" android:translateY="${fmt(ty)}">
${paths.join('\n')}
  </group>
</vector>
`;
}

const svg = fs.readFileSync(path.join(root, 'assets', 'app-icon.svg'), 'utf8');
const drawable = path.join(res, 'drawable');
fs.mkdirSync(drawable, { recursive: true });
fs.writeFileSync(path.join(drawable, 'cheslan_splash_icon.xml'), svgToVectorDrawable(svg));
console.log('android overlay applied (splash logo generated from assets/app-icon.svg)');