// Writes a call to a stereo 16-bit WAV file at 8 kHz: left = caller, right = agent.
import fs from 'node:fs';
import path from 'node:path';

const RATE = 8000;

export class WavRecorder {
  constructor(file) {
    this.file = file;
    this.pending = [];
    this.pendingBytes = 0;
    this.bytes = 0;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.fd = fs.openSync(file, 'w');
    fs.writeSync(this.fd, this.header(0), 0, 44, 0);
  }

  header(dataBytes) {
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + dataBytes, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(2, 22);
    h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(16, 34);
    h.write('data', 36); h.writeUInt32LE(dataBytes, 40);
    return h;
  }

  add(left, right) {
    if (this.fd === null) return;
    const out = Buffer.alloc(left.length * 4);
    for (let i = 0; i < left.length; i++) { out.writeInt16LE(left[i], i * 4); out.writeInt16LE(right[i], i * 4 + 2); }
    this.pending.push(out);
    this.pendingBytes += out.length;
    if (this.pendingBytes >= RATE * 4) this.flush(); // about once a second
  }

  flush() {
    if (this.fd === null || !this.pendingBytes) return;
    const buf = Buffer.concat(this.pending);
    fs.writeSync(this.fd, buf, 0, buf.length, 44 + this.bytes); // always an explicit position: never rely on the file pointer
    this.bytes += buf.length;
    this.pending = [];
    this.pendingBytes = 0;
    fs.writeSync(this.fd, this.header(this.bytes), 0, 44, 0); // keep the file playable even if the app is killed
  }

  close() {
    if (this.fd === null) return;
    this.flush();
    fs.closeSync(this.fd);
    this.fd = null;
  }
}
