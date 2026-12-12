/**
 * generate-icons.mjs
 * Generates all CivicFix raster brand icons & the 1200×630 Open Graph card
 * directly from vector SVG masters using sharp.
 *
 * Run from client/ directory:
 *   node generate-icons.mjs
 *
 * Outputs:
 *   public/favicon.ico                   (multi-size 16/32/48 ICO for scrapers & legacy)
 *   public/icons/favicon-32.png          (32×32 — rounded tile)
 *   public/icons/favicon-48.png          (48×48 — Google favicon crawler standard)
 *   public/icons/apple-touch-icon.png    (180×180 — full-bleed iOS tile)
 *   public/icons/icon-192.png            (192×192 — rounded tile)
 *   public/icons/icon-512.png            (512×512 — rounded tile)
 *   public/icons/maskable-512.png        (512×512 — full-bleed with safe-zone padding)
 *   public/icons/pwa-192x192.png         (192×192 — vite-plugin-pwa / push icon)
 *   public/icons/pwa-512x512.png         (512×512 — vite-plugin-pwa)
 *   public/og-image.png                  (1200×630 — Open Graph / Twitter social card)
 */

import sharp from 'sharp';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC_SVG   = join(__dirname, 'public/favicon.svg');

mkdirSync(join(__dirname, 'public/icons'), { recursive: true });

// Master CivicFix Shield-Pin geometry (48×48 viewBox)
const PIN_PATH =
  'M 39.36 25.05 ' +
  'C 38.45 30.80, 33.40 36.85, 25.25 43.15 ' +
  'Q 23.50 44.50, 21.75 43.15 ' +
  'C 12.10 35.70, 7.00 28.80, 7.00 20.50 ' +
  'A 16.5 16.5 0 0 1 29.68 5.20 ' +
  'A 3.5 3.5 0 0 1 27.06 11.69 ' +
  'A 9.5 9.5 0 1 0 32.63 23.12 ' +
  'A 3.5 3.5 0 0 1 39.36 25.05 Z';

const CHECK_SHORT = 'M 18.2 20.5 L 22.6 24.9';
const CHECK_LONG  = 'M 22.6 24.9 L 39.2 8.3';

/**
 * Build a crisp full-bleed icon SVG (no rounded corners or transparent halo —
 * ideal for iOS apple-touch-icon and Android adaptive/maskable icons).
 */
function buildFullBleedIconSvg(size, markFraction = 0.72) {
  const markSize = size * markFraction;
  const offset   = (size - markSize) / 2;
  const scale    = markSize / 48;

  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none">
    <defs>
      <linearGradient id="bg" x1="0.1" y1="0" x2="0.9" y2="1">
        <stop offset="0%" stop-color="#11698F" />
        <stop offset="55%" stop-color="#0B4F6C" />
        <stop offset="100%" stop-color="#062F42" />
      </linearGradient>
      <linearGradient id="short" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#E5850B" />
        <stop offset="100%" stop-color="#C26A07" />
      </linearGradient>
      <linearGradient id="long" x1="0" y1="1" x2="1" y2="0">
        <stop offset="0%" stop-color="#E5850B" />
        <stop offset="50%" stop-color="#F59E0B" />
        <stop offset="100%" stop-color="#FCD34D" />
      </linearGradient>
    </defs>
    <rect width="${size}" height="${size}" fill="url(#bg)" />
    <g transform="translate(${offset}, ${offset}) scale(${scale})">
      <path d="${PIN_PATH}" fill="#ffffff" />
      <path d="${CHECK_SHORT}" stroke="url(#short)" stroke-width="4.6" stroke-linecap="round" />
      <path d="${CHECK_LONG}" stroke="url(#long)" stroke-width="4.6" stroke-linecap="round" />
    </g>
  </svg>`);
}

/**
 * Build the 1200×630 Open Graph / Twitter social preview card.
 */
function buildOgImageSvg() {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" fill="none">
    <defs>
      <linearGradient id="ogBg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#0D5E80" />
        <stop offset="52%" stop-color="#0B4F6C" />
        <stop offset="100%" stop-color="#052A3B" />
      </linearGradient>
      <radialGradient id="glowAmber" cx="82%" cy="22%" r="48%">
        <stop offset="0%" stop-color="#F59E0B" stop-opacity="0.18" />
        <stop offset="100%" stop-color="#F59E0B" stop-opacity="0" />
      </radialGradient>
      <radialGradient id="glowTeal" cx="18%" cy="78%" r="52%">
        <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.14" />
        <stop offset="100%" stop-color="#38BDF8" stop-opacity="0" />
      </radialGradient>
      <pattern id="ogGrid" width="48" height="48" patternUnits="userSpaceOnUse">
        <path d="M 48 0 L 0 0 0 48" fill="none" stroke="rgba(255,255,255,0.045)" stroke-width="1" />
      </pattern>
      <linearGradient id="short" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#E5850B" />
        <stop offset="100%" stop-color="#C26A07" />
      </linearGradient>
      <linearGradient id="long" x1="0" y1="1" x2="1" y2="0">
        <stop offset="0%" stop-color="#E5850B" />
        <stop offset="50%" stop-color="#F59E0B" />
        <stop offset="100%" stop-color="#FCD34D" />
      </linearGradient>
    </defs>

    <!-- Background layers -->
    <rect width="1200" height="630" fill="url(#ogBg)" />
    <rect width="1200" height="630" fill="url(#ogGrid)" />
    <rect width="1200" height="630" fill="url(#glowAmber)" />
    <rect width="1200" height="630" fill="url(#glowTeal)" />

    <!-- Subtle framing accent bar at top -->
    <rect x="0" y="0" width="1200" height="6" fill="url(#long)" />

    <!-- Emblem badge container (left) -->
    <g transform="translate(115, 195)">
      <rect width="210" height="210" rx="48" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.18)" stroke-width="2" />
      <g transform="translate(30, 30) scale(3.125)">
        <path d="${PIN_PATH}" fill="#ffffff" />
        <path d="${CHECK_SHORT}" stroke="url(#short)" stroke-width="4.6" stroke-linecap="round" />
        <path d="${CHECK_LONG}" stroke="url(#long)" stroke-width="4.6" stroke-linecap="round" />
      </g>
    </g>

    <!-- Brand wordmark & tagline (right) -->
    <text x="372" y="292" font-family="Segoe UI, Inter, Arial, sans-serif" font-size="108" font-weight="800" letter-spacing="-3.5">
      <tspan fill="#ffffff">Civic</tspan><tspan fill="#F59E0B">Fix</tspan>
    </text>

    <text x="376" y="352" font-family="Segoe UI, Inter, Arial, sans-serif" font-size="31" font-weight="500" fill="rgba(255,255,255,0.88)">
      Report issues. Stay safe. Strengthen your community.
    </text>

    <!-- Feature pills -->
    <g transform="translate(376, 392)">
      <rect x="0" y="0" width="216" height="44" rx="22" fill="rgba(255,255,255,0.10)" stroke="rgba(255,255,255,0.20)" stroke-width="1.2" />
      <circle cx="24" cy="22" r="5" fill="#4ADE80" />
      <text x="40" y="28" font-family="Segoe UI, Arial, sans-serif" font-size="18" font-weight="600" fill="#ffffff">Civic Issue Tracking</text>

      <rect x="234" y="0" width="248" height="44" rx="22" fill="rgba(245,158,11,0.16)" stroke="rgba(245,158,11,0.42)" stroke-width="1.2" />
      <circle cx="258" cy="22" r="5" fill="#FBBF24" />
      <text x="274" y="28" font-family="Segoe UI, Arial, sans-serif" font-size="18" font-weight="600" fill="#FEF3C7">Real-Time Safety SOS</text>
    </g>
  </svg>`);
}

async function makeRoundedIconBuffer(size) {
  const svgBuf  = readFileSync(SRC_SVG);
  const density = Math.max(144, Math.ceil((size / 64) * 96));

  return sharp(svgBuf, { density })
    .resize(size, size)
    .png()
    .toBuffer();
}

async function makeRoundedIcon(size, outputPath) {
  const buf = await makeRoundedIconBuffer(size);
  writeFileSync(outputPath, buf);
  console.log(`✅  ${size}×${size}  →  ${outputPath}`);
}

/**
 * Pack PNG frames (16×16, 32×32, 48×48) into a standard binary ICO container
 * (modern Windows Vista+ / browser / crawler spec supports PNG-encoded frames).
 */
async function makeFaviconIco(outputPath) {
  const sizes  = [16, 32, 48];
  const frames = await Promise.all(sizes.map((s) => makeRoundedIconBuffer(s)));

  const headerSize = 6;
  const dirEntrySize = 16;
  let dataOffset = headerSize + dirEntrySize * frames.length;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);             // Reserved
  header.writeUInt16LE(1, 2);             // Type: 1 = ICO
  header.writeUInt16LE(frames.length, 4); // Image count

  const dirEntries = frames.map((png, idx) => {
    const size = sizes[idx];
    const entry = Buffer.alloc(dirEntrySize);
    entry.writeUInt8(size === 256 ? 0 : size, 0); // Width
    entry.writeUInt8(size === 256 ? 0 : size, 1); // Height
    entry.writeUInt8(0, 2);                       // Color palette
    entry.writeUInt8(0, 3);                       // Reserved
    entry.writeUInt16LE(1, 4);                    // Color planes
    entry.writeUInt16LE(32, 6);                   // Bits per pixel
    entry.writeUInt32LE(png.length, 8);           // Image size in bytes
    entry.writeUInt32LE(dataOffset, 12);          // Offset to PNG data
    dataOffset += png.length;
    return entry;
  });

  const icoBuffer = Buffer.concat([header, ...dirEntries, ...frames]);
  writeFileSync(outputPath, icoBuffer);
  console.log(`✅  16/32/48 ICO  →  ${outputPath}`);
}

async function makeFullBleedIcon(size, outputPath, markFraction) {
  const svgBuf = buildFullBleedIconSvg(size, markFraction);

  await sharp(svgBuf)
    .resize(size, size)
    .png()
    .toFile(outputPath);

  console.log(`✅  ${size}×${size} (full-bleed)  →  ${outputPath}`);
}

(async () => {
  try {
    await makeFaviconIco(join(__dirname, 'public/favicon.ico'));
    await makeRoundedIcon(32,   join(__dirname, 'public/icons/favicon-32.png'));
    await makeRoundedIcon(48,   join(__dirname, 'public/icons/favicon-48.png'));
    await makeFullBleedIcon(180, join(__dirname, 'public/icons/apple-touch-icon.png'), 0.72);
    await makeRoundedIcon(192,  join(__dirname, 'public/icons/icon-192.png'));
    await makeRoundedIcon(512,  join(__dirname, 'public/icons/icon-512.png'));
    // Adaptive maskable icon: mark fits comfortably inside Android's inner 66–80% safe zone
    await makeFullBleedIcon(512, join(__dirname, 'public/icons/maskable-512.png'), 0.60);
    // Aliases expected by vite-plugin-pwa & sw.js
    await makeRoundedIcon(192,  join(__dirname, 'public/icons/pwa-192x192.png'));
    await makeRoundedIcon(512,  join(__dirname, 'public/icons/pwa-512x512.png'));

    // Open Graph 1200×630 card
    const ogPath = join(__dirname, 'public/og-image.png');
    await sharp(buildOgImageSvg()).png().toFile(ogPath);
    console.log(`✅  1200×630  →  ${ogPath}`);

    console.log('\n🎉  All CivicFix icons and OG image generated successfully.');
  } catch (err) {
    console.error('Icon generation failed:', err);
    process.exit(1);
  }
})();
