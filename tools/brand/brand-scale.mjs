#!/usr/bin/env node
/**
 * Escala de 12 tonos (25–950) derivada del azul corporativo #42A3B1 en OKLCH:
 * mismo tono (hue), 500 = color del manual, luminosidad escalonada y croma
 * reducido en los extremos para que todos los tonos queden dentro de sRGB.
 * La usa libs/shared/tailadmin/src/styles/tailadmin.css (--color-brand-*).
 *
 * Uso: node tools/brand/brand-scale.mjs   (imprime la escala y los contrastes)
 */
const BASE = '#42A3B1';

const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGam = (c) =>
  c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
const hex2rgb = (h) =>
  [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const rgb2hex = (rgb) =>
  '#' +
  rgb
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, v)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')
    .toUpperCase();

function rgb2oklch(rgb) {
  const [r, g, b] = rgb.map(toLin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), Math.atan2(B, A)];
}
function oklch2rgb([L, C, H]) {
  const A = C * Math.cos(H);
  const B = C * Math.sin(H);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map(toGam);
}
const inGamut = (rgb) => rgb.every((v) => v >= -1e-4 && v <= 1 + 1e-4);

const [L0, C0, H0] = rgb2oklch(hex2rgb(BASE));
// Luminosidad objetivo y factor de croma por tono.
const STEPS = {
  25: [0.985, 0.12],
  50: [0.97, 0.2],
  100: [0.94, 0.35],
  200: [0.89, 0.55],
  300: [0.82, 0.75],
  400: [0.74, 0.92],
  500: [L0, 1],
  600: [L0 - 0.08, 0.95],
  700: [L0 - 0.16, 0.85],
  800: [L0 - 0.24, 0.72],
  900: [L0 - 0.31, 0.6],
  950: [L0 - 0.39, 0.45],
};
export const scale = {};
for (const [step, [L, k]] of Object.entries(STEPS)) {
  if (step === '500') {
    scale[step] = BASE;
    continue;
  }
  let C = C0 * k;
  let rgb = oklch2rgb([L, C, H0]);
  while (!inGamut(rgb) && C > 0) {
    C -= 0.002;
    rgb = oklch2rgb([L, C, H0]);
  }
  scale[step] = rgb2hex(rgb);
}

const lum = (h) => {
  const [r, g, b] = hex2rgb(h).map(toLin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => {
  const x = lum(a),
    y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

if (process.argv[1]?.endsWith('brand-scale.mjs')) {
  for (const [k, v] of Object.entries(scale))
    console.log(`  --color-brand-${k}: ${v.toLowerCase()};`);
  const W = '#FFFFFF',
    DARK = '#211915',
    G900 = '#101828';
  const pairs = [
    ['texto brand-700 sobre blanco', scale[700], W],
    ['texto brand-700 sobre brand-50 (menú activo)', scale[700], scale[50]],
    ['texto brand-800 sobre brand-100 (avatar)', scale[800], scale[100]],
    ['texto brand-400 sobre gray-900 (oscuro)', scale[400], G900],
    ['texto brand-300 sobre gray-900 (oscuro)', scale[300], G900],
    ['texto brand-dark sobre brand-500 (botón)', DARK, scale[500]],
    ['texto brand-dark sobre brand-400 (botón hover)', DARK, scale[400]],
    ['texto blanco sobre brand-700', W, scale[700]],
    ['texto blanco sobre brand-500', W, scale[500]],
  ];
  for (const [n, a, b] of pairs)
    console.log(`${contrast(a, b).toFixed(2).padStart(6)}:1  ${n}`);
}
