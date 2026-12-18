// 生成 Tauri 打包所需的图标：32/128/256/512 PNG + icon.ico（内嵌 32 与 256 的 PNG）
// 纯 Node 实现（zlib + 手写 PNG/ICO 容器），不依赖任何图形库。
// 用法：node scripts/gen-icons.mjs

import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(scriptDir, "../src-tauri/icons");
fs.mkdirSync(outDir, { recursive: true });

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0; // filter: none
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function inRoundedRect(x, y, r) {
  const cx = Math.min(Math.max(x, r), 1 - r);
  const cy = Math.min(Math.max(y, r), 1 - r);
  return Math.hypot(x - cx, y - cy) <= r;
}

// 采样一个点（归一化坐标）的颜色：[r, g, b, a]
function sampleColor(x, y) {
  if (!inRoundedRect(x, y, 0.2)) return [0, 0, 0, 0];

  let color = [37, 99, 235, 255]; // #2563eb 蓝底

  const half = 0.037; // 笔画半宽
  const d1 = distToSegment(x, y, 0.27, 0.3, 0.5, 0.5);
  const d2 = distToSegment(x, y, 0.5, 0.5, 0.27, 0.7);
  const inChevron = Math.min(d1, d2) <= half;
  const inUnderscore = x >= 0.55 && x <= 0.74 && y >= 0.66 && y <= 0.735;

  if (inChevron || inUnderscore) color = [255, 255, 255, 255];
  return color;
}

function render(size) {
  const buf = Buffer.alloc(size * size * 4);
  const ss = 4; // 4x4 超采样抗锯齿
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < ss; sy += 1) {
        for (let sx = 0; sx < ss; sx += 1) {
          const x = (px + (sx + 0.5) / ss) / size;
          const y = (py + (sy + 0.5) / ss) / size;
          const c = sampleColor(x, y);
          r += c[0] * c[3];
          g += c[1] * c[3];
          b += c[2] * c[3];
          a += c[3];
        }
      }
      const idx = (py * size + px) * 4;
      if (a > 0) {
        buf[idx] = Math.round(r / a);
        buf[idx + 1] = Math.round(g / a);
        buf[idx + 2] = Math.round(b / a);
        buf[idx + 3] = Math.round(a / (ss * ss));
      }
    }
  }
  return encodePng(size, size, buf);
}

function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);

  const dir = [];
  let offset = 6 + 16 * entries.length;
  for (const entry of entries) {
    const e = Buffer.alloc(16);
    e[0] = entry.size >= 256 ? 0 : entry.size;
    e[1] = entry.size >= 256 ? 0 : entry.size;
    e[2] = 0;
    e[3] = 0;
    e.writeUInt16LE(1, 4); // planes
    e.writeUInt16LE(32, 6); // bpp
    e.writeUInt32LE(entry.data.length, 8);
    e.writeUInt32LE(offset, 12);
    dir.push(e);
    offset += entry.data.length;
  }
  return Buffer.concat([header, ...dir, ...entries.map((e) => e.data)]);
}

const png32 = render(32);
const png128 = render(128);
const png256 = render(256);
const png512 = render(512);

fs.writeFileSync(path.join(outDir, "32x32.png"), png32);
fs.writeFileSync(path.join(outDir, "128x128.png"), png128);
fs.writeFileSync(path.join(outDir, "128x128@2x.png"), png256);
fs.writeFileSync(path.join(outDir, "icon.png"), png512);
fs.writeFileSync(
  path.join(outDir, "icon.ico"),
  buildIco([
    { size: 32, data: png32 },
    { size: 256, data: png256 },
  ]),
);

console.log("icons written to", outDir);
for (const name of ["32x32.png", "128x128.png", "128x128@2x.png", "icon.png", "icon.ico"]) {
  console.log(" -", name, fs.statSync(path.join(outDir, name)).size, "bytes");
}
