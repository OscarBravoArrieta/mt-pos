#!/usr/bin/env node
/**
 * Genera los íconos de marca a partir del isotipo MT blanco sobre el azul
 * corporativo: favicons, íconos PWA/Apple y el ícono del lanzador de Android.
 *
 * Uso: node tools/brand/generate-icons.mjs
 *
 * Fuente: libs/shared/ui/src/assets/brand/isotipo-blanco.svg
 * Salidas:
 *   - libs/shared/ui/src/assets/brand/icons/  (web; cada app los publica en la raíz)
 *   - apps/app-pos-mobile/android/app/src/main/res/  (lanzador de Android)
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BRAND_DIR = join(ROOT, 'libs/shared/ui/src/assets/brand');
const ICONS_DIR = join(BRAND_DIR, 'icons');
const ANDROID_RES = join(ROOT, 'apps/app-pos-mobile/android/app/src/main/res');

/** Azul corporativo (manual de identidad). */
const BRAND_PRIMARY = '#42A3B1';

// Isotipo blanco: se incrusta como <svg> anidado dentro de cada lienzo.
const isotipoSource = readFileSync(
  join(BRAND_DIR, 'isotipo-blanco.svg'),
  'utf8',
);
const viewBox = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(isotipoSource);
if (!viewBox) {
  throw new Error('isotipo-blanco.svg no tiene un viewBox "0 0 ancho alto".');
}
const ISO_W = Number(viewBox[1]);
const ISO_H = Number(viewBox[2]);
const isotipoInner = isotipoSource
  .replace(/<\?xml[^>]*>\s*/, '')
  .replace(/<title>[^<]*<\/title>\s*/, '');

/**
 * Lienzo cuadrado de 100×100 con el isotipo centrado.
 * @param {object} o
 * @param {'none'|'square'|'rounded'|'circle'} o.background Forma del fondo azul.
 * @param {number} o.scale Ancho del isotipo como fracción del lienzo.
 */
function canvasSvg({ background, scale }) {
  const size = 100;
  const w = size * scale;
  const h = (w * ISO_H) / ISO_W;
  const x = (size - w) / 2;
  const y = (size - h) / 2;
  const bg = {
    none: '',
    square: `<rect width="100" height="100" fill="${BRAND_PRIMARY}"/>`,
    rounded: `<rect width="100" height="100" rx="18" fill="${BRAND_PRIMARY}"/>`,
    circle: `<circle cx="50" cy="50" r="50" fill="${BRAND_PRIMARY}"/>`,
  }[background];
  const iso = isotipoInner.replace(
    /<svg\b[^>]*>/,
    `<svg x="${x.toFixed(3)}" y="${y.toFixed(3)}" width="${w.toFixed(3)}" height="${h.toFixed(3)}" viewBox="0 0 ${ISO_W} ${ISO_H}">`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100" width="100" height="100">${bg}${iso}</svg>`;
}

/** Rasteriza un lienzo a PNG cuadrado de `px` píxeles. */
function png(svg, px) {
  // density en ppp: el lienzo mide 100 unidades = 100 px a 72 ppp.
  return sharp(Buffer.from(svg), { density: (72 * px) / 100 })
    .resize(px, px)
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** Arma un .ico con PNG embebidos (formato admitido desde Windows Vista). */
function ico(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(e);
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

function write(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  console.log('  ', path.slice(ROOT.length + 1).replaceAll('\\', '/'));
}

// Escalas del isotipo según la zona segura de cada formato.
const FAVICON = canvasSvg({ background: 'rounded', scale: 0.8 });
const FULL_BLEED = canvasSvg({ background: 'square', scale: 0.7 }); // iOS redondea las esquinas
const MASKABLE = canvasSvg({ background: 'square', scale: 0.62 }); // zona segura: círculo del 80 %
const ANDROID_LEGACY = canvasSvg({ background: 'rounded', scale: 0.7 });
const ANDROID_ROUND = canvasSvg({ background: 'circle', scale: 0.62 });
const ANDROID_FOREGROUND = canvasSvg({ background: 'none', scale: 0.5 }); // zona segura 66 de 108 dp

console.log('Íconos web:');
write(join(ICONS_DIR, 'favicon.svg'), FAVICON);
write(
  join(ICONS_DIR, 'favicon.ico'),
  ico(
    await Promise.all(
      [16, 32, 48].map(async (size) => ({
        size,
        data: await png(FAVICON, size),
      })),
    ),
  ),
);
write(join(ICONS_DIR, 'apple-touch-icon.png'), await png(FULL_BLEED, 180));
write(join(ICONS_DIR, 'icon-192.png'), await png(FAVICON, 192));
write(join(ICONS_DIR, 'icon-512.png'), await png(FAVICON, 512));
write(join(ICONS_DIR, 'icon-maskable-512.png'), await png(MASKABLE, 512));

console.log('Lanzador de Android (app-pos-mobile):');
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
for (const [density, factor] of Object.entries(DENSITIES)) {
  const dir = join(ANDROID_RES, `mipmap-${density}`);
  write(join(dir, 'ic_launcher.png'), await png(ANDROID_LEGACY, 48 * factor));
  write(
    join(dir, 'ic_launcher_round.png'),
    await png(ANDROID_ROUND, 48 * factor),
  );
  write(
    join(dir, 'ic_launcher_foreground.png'),
    await png(ANDROID_FOREGROUND, 108 * factor),
  );
}
write(
  join(ANDROID_RES, 'values/ic_launcher_background.xml'),
  `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${BRAND_PRIMARY}</color>\n</resources>\n`,
);
