// G.711 codecs and sample-rate conversion (phone = 8 kHz, Gemini in = 16 kHz, out = 24 kHz).
const clamp = (v) => (v > 32767 ? 32767 : v < -32768 ? -32768 : v);

const ulawDec = new Int16Array(256), alawDec = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  let u = ~i & 0xff;
  let t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4);
  ulawDec[i] = u & 0x80 ? 0x84 - t : t - 0x84;
  const a = i ^ 0x55;
  const seg = (a & 0x70) >> 4;
  let v = (a & 0x0f) << 4;
  v = seg === 0 ? v + 8 : (v + 0x108) << (seg - 1);
  alawDec[i] = a & 0x80 ? v : -v;
}

function ulawEnc(s) {
  const sign = s < 0 ? 0x80 : 0;
  let v = Math.min(Math.abs(s), 32635) + 0x84;
  let exp = 7;
  for (let mask = 0x4000; !(v & mask) && exp > 0; mask >>= 1) exp--;
  return ~(sign | (exp << 4) | ((v >> (exp + 3)) & 0x0f)) & 0xff;
}

function alawEnc(s) {
  const sign = s >= 0 ? 0x80 : 0;
  let v = Math.min(s >= 0 ? s : -s - 1, 32767);
  let exp = 7;
  for (let mask = 0x4000; !(v & mask) && exp > 0; mask >>= 1) exp--;
  const mant = exp === 0 ? (v >> 4) & 0x0f : (v >> (exp + 3)) & 0x0f;
  return (sign | (exp << 4) | mant) ^ 0x55;
}

export function decode(buf, pt) {
  const table = pt === 8 ? alawDec : ulawDec;
  const out = new Int16Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = table[buf[i]];
  return out;
}
export function encode(pcm, pt) {
  const enc = pt === 8 ? alawEnc : ulawEnc;
  const out = Buffer.alloc(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = enc(pcm[i]);
  return out;
}

function lowpass(taps, cutoff) { // cutoff as a fraction of the sample rate
  const h = [], mid = (taps - 1) / 2;
  for (let i = 0; i < taps; i++) {
    const x = i - mid;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    h.push(sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1))));
  }
  const sum = h.reduce((a, b) => a + b, 0);
  return h.map((v) => v / sum);
}

// Streaming resampler for integer ratios; keeps filter state between chunks.
export function resampler(up, down) {
  const h = lowpass(48, 0.45 / Math.max(up, down));
  const hist = new Float64Array(h.length);
  let pos = 0, phase = 0;
  return (input) => {
    const out = [];
    for (let i = 0; i < input.length; i++) {
      for (let u = 0; u < up; u++) {
        hist[pos] = u === 0 ? input[i] * up : 0;
        pos = (pos + 1) % h.length;
        if (phase === 0) {
          let acc = 0;
          for (let t = 0; t < h.length; t++) acc += h[t] * hist[(pos + t) % h.length];
          out.push(clamp(Math.round(acc)));
        }
        phase = (phase + 1) % down;
      }
    }
    return Int16Array.from(out);
  };
}

export const toBuffer = (pcm) => Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
export function fromBuffer(buf) {
  const out = new Int16Array(buf.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = buf.readInt16LE(i * 2);
  return out;
}
