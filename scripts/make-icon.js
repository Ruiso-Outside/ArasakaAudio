// Desenha icons/audio.png (256x256): barras de som vermelhas presas sob uma linha de limite, num escudo escuro (estilo Arasaka).
// Só Node (zlib), sem dependências: supersampling 4x e PNG montado à mão (mesmo método do Arasaka Netwatch).
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const N = 256, SS = 4;
const px = new Float32Array(N * N * 4);
const RED = [255, 0, 0], DARK = [12, 12, 14], DIM = [110, 16, 16], WARN = [255, 194, 26];
const inShield = (x, y) => { const m = 14, c = 46; if (x < m || y < m || x > N - m || y > N - m) return false; return x + y > m * 2 + c - 18 && (N - x) + (N - y) > m * 2 + c - 18; };
// barras do equalizador: [centro x, altura natural]; a linha do limite fica em y = 92
const BARS = [[66, 70], [98, 150], [130, 120], [162, 175], [194, 95]];
const BASE = 200, LIMIT = 92, W = 12;

for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
  const acc = [0, 0, 0, 0];
  for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
    const X = x + (sx + 0.5) / SS, Y = y + (sy + 0.5) / SS;
    if (!inShield(X, Y)) continue;
    let c = DARK;
    if (!inShield(X - 7, Y) || !inShield(X + 7, Y) || !inShield(X, Y - 7) || !inShield(X, Y + 7)) c = RED;
    else {
      for (const [bx, h] of BARS) {
        if (Math.abs(X - bx) > W) continue;
        const top = BASE - h;
        if (Y <= BASE && Y >= Math.max(top, LIMIT)) c = RED;              // som que passa
        else if (Y < LIMIT && Y >= top && Y <= BASE) c = DIM;             // o que foi cortado (acima do limite)
      }
      if (Math.abs(Y - LIMIT) < 3 && X > 40 && X < 216) c = WARN;        // linha do limite
    }
    acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; acc[3] += 255;
  }
  const k = SS * SS, i = (y * N + x) * 4;
  px[i + 3] = acc[3] / k;
  if (acc[3]) for (let j = 0; j < 3; j++) px[i + j] = acc[j] / (acc[3] / 255);
}

const raw = Buffer.alloc((N * 4 + 1) * N);
for (let y = 0; y < N; y++) { raw[y * (N * 4 + 1)] = 0; for (let x = 0; x < N * 4; x++) raw[y * (N * 4 + 1) + 1 + x] = Math.max(0, Math.min(255, Math.round(px[y * N * 4 + x]))); }
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const v of b) c = crcTable[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
const out = path.join(__dirname, "..", "icons", "audio.png");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log("ícone:", out, png.length, "bytes");
