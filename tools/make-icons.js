// make-icons.js — Draws the MindPing icons (a dot with "ping" rings) as PNG files, no dependencies.
// Run: node tools/make-icons.js
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT = path.join(__dirname, '..', 'assets');

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Coverage of each shape at a point in unit coordinates (0..1), with 4x4 supersampling.
function draw(size, { bg, fg, withTile }) {
  const buf = Buffer.alloc(size * size * 4);
  const S = 4;
  const inTile = (x, y) => {
    const r = 0.22, m = 0.04;
    const cx = Math.min(Math.max(x, m + r), 1 - m - r);
    const cy = Math.min(Math.max(y, m + r), 1 - m - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r && x >= m && x <= 1 - m && y >= m && y <= 1 - m;
  };
  const scale = withTile ? 1 : 1.25; // without a tile the mark fills more of the canvas
  const mark = (x, y) => {
    const d = Math.hypot(x - 0.5, y - 0.5) * scale;
    if (d <= 0.12) return 1; // dot
    if (Math.abs(d - 0.235) <= 0.035) return 0.9; // inner ring
    if (Math.abs(d - 0.345) <= 0.03) return 0.45; // outer ring (fainter)
    return 0;
  };
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const x = (px + (sx + 0.5) / S) / size;
          const y = (py + (sy + 0.5) / S) / size;
          let cr = 0, cg = 0, cb = 0, ca = 0;
          if (withTile && inTile(x, y)) [cr, cg, cb, ca] = [...bg, 1];
          const m = mark(x, y);
          if (m && (!withTile || inTile(x, y))) {
            cr = cr * (1 - m) + fg[0] * m;
            cg = cg * (1 - m) + fg[1] * m;
            cb = cb * (1 - m) + fg[2] * m;
            ca = ca + m * (1 - ca);
          }
          r += cr * ca; g += cg * ca; b += cb * ca; a += ca;
        }
      }
      const i = (py * size + px) * 4;
      const n = S * S;
      buf[i + 3] = Math.round((a / n) * 255);
      if (a > 0) {
        buf[i] = Math.round(r / a);
        buf[i + 1] = Math.round(g / a);
        buf[i + 2] = Math.round(b / a);
      }
    }
  }
  return png(size, buf);
}

fs.mkdirSync(OUT, { recursive: true });
const BLUE = [44, 85, 199];
const WHITE = [255, 255, 255];
fs.writeFileSync(path.join(OUT, 'icon.png'), draw(512, { bg: BLUE, fg: WHITE, withTile: true }));
fs.writeFileSync(path.join(OUT, 'tray.png'), draw(32, { bg: BLUE, fg: WHITE, withTile: true }));
fs.writeFileSync(path.join(OUT, 'trayTemplate.png'), draw(22, { fg: [0, 0, 0], withTile: false }));
fs.writeFileSync(path.join(OUT, 'trayTemplate@2x.png'), draw(44, { fg: [0, 0, 0], withTile: false }));
console.log('Icons written to', OUT);
