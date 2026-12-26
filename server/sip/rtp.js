import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { encode, decode } from '../audio.js';

const FRAME = 160; // 20 ms at 8 kHz

export class RtpSession extends EventEmitter {
  constructor() {
    super();
    this.queue = [];
    this.queued = 0;
    this.seq = crypto.randomInt(65536);
    this.ts = crypto.randomInt(2 ** 31);
    this.ssrc = crypto.randomInt(2 ** 31);
    this.codec = 8;
    this.live = false; // audio goes to the agent only after the call is answered (not ringback / early media)
  }

  async open(base = 4000, span = 50) {
    for (let attempt = 0; attempt < 30; attempt++) {
      const port = base + 2 * crypto.randomInt(span);
      const sock = dgram.createSocket('udp4');
      const ok = await new Promise((res) => {
        sock.once('error', () => res(false));
        sock.bind(port, () => res(true));
      });
      if (!ok) { sock.close(); continue; }
      this.sock = sock;
      this.port = port;
      sock.on('error', () => {});
      sock.on('message', (m, from) => this.receive(m, from));
      return port;
    }
    throw new Error('No free RTP port');
  }

  setRemote({ ip, port, codec }) {
    this.remote = { ip, port };
    this.codec = codec;
    this.latched = false;
  }

  receive(m, from) {
    if (m.length < 12 || m[0] >> 6 !== 2 || !this.remote) return;
    const pt = m[1] & 0x7f;
    if (pt !== 0 && pt !== 8) return; // ignore DTMF / comfort noise; accept either G.711 flavour
    let off = 12 + (m[0] & 0x0f) * 4;
    if (m[0] & 0x10) off += 4 + m.readUInt16BE(off + 2) * 4;
    const end = m[0] & 0x20 ? m.length - m[m.length - 1] : m.length;
    if (end <= off) return;
    // Symmetric RTP: reply to where the audio really comes from (needed behind NAT).
    if (!this.latched) { this.remote = { ip: from.address, port: from.port }; this.latched = true; }
    else if (from.address !== this.remote.ip || from.port !== this.remote.port) return;
    const pcm = decode(m.subarray(off, end), pt);
    if (this.recorder) { this.rx.push(pcm); this.rxLen += pcm.length; }
    if (this.live) this.emit('audio', pcm);
  }

  // Record both directions. Called when the call is answered.
  record(recorder) { this.recorder = recorder; this.rx = []; this.rxLen = 0; }

  // Take exactly n caller samples (silence if nothing arrived), so both channels stay in step.
  takeRx(n) {
    if (this.rxLen > 4000) { // more than 0.5 s behind: skip ahead rather than drift
      while (this.rxLen > 800 && this.rx.length) this.rxLen -= this.rx.shift().length;
    }
    const out = new Int16Array(n);
    let filled = 0;
    while (filled < n && this.rx.length) {
      const head = this.rx[0], k = Math.min(n - filled, head.length);
      out.set(head.subarray(0, k), filled);
      filled += k;
      if (k === head.length) this.rx.shift(); else this.rx[0] = head.subarray(k);
    }
    this.rxLen -= filled;
    return out;
  }

  start() {
    if (this.timer) return;
    let next = performance.now();
    const tick = () => {
      this.sendFrame();
      next += 20;
      if (performance.now() - next > 200) next = performance.now();
      this.timer = setTimeout(tick, Math.max(0, next - performance.now()));
    };
    tick();
  }

  write(pcm) { this.queue.push(pcm); this.queued += pcm.length; }
  flush() { this.queue = []; this.queued = 0; }
  get queuedMs() { return this.queued / 8; }

  sendFrame() {
    if (!this.remote || !this.sock) return;
    const frame = new Int16Array(FRAME); // silence when idle keeps the NAT path open
    let filled = 0;
    while (filled < FRAME && this.queue.length) {
      const head = this.queue[0];
      const n = Math.min(FRAME - filled, head.length);
      frame.set(head.subarray(0, n), filled);
      filled += n;
      if (n === head.length) this.queue.shift(); else this.queue[0] = head.subarray(n);
    }
    this.queued -= filled;
    if (this.recorder) { try { this.recorder.add(this.takeRx(FRAME), frame); } catch { this.recorder = null; } }
    const hdr = Buffer.alloc(12);
    hdr[0] = 0x80;
    hdr[1] = this.codec;
    hdr.writeUInt16BE(this.seq, 2);
    hdr.writeUInt32BE(this.ts >>> 0, 4);
    hdr.writeUInt32BE(this.ssrc, 8);
    this.seq = (this.seq + 1) & 0xffff;
    this.ts = (this.ts + FRAME) >>> 0;
    this.sock.send(Buffer.concat([hdr, encode(frame, this.codec)]), this.remote.port, this.remote.ip, () => {});
  }

  close() {
    try { this.recorder?.close(); } catch { /* disk problem: the call itself must still end cleanly */ }
    this.recorder = null;
    clearTimeout(this.timer);
    this.timer = null;
    this.sock?.close();
    this.sock = null;
  }
}
