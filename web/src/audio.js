// Browser test call: microphone -> server -> Gemini -> speakers.
const WORKLET = `
class Mic extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Int16Array(640); this.n = 0; }
  process(inputs) {
    const ch = inputs[0][0];
    if (ch) for (const v of ch) {
      this.buf[this.n++] = Math.max(-1, Math.min(1, v)) * 32767;
      if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice().buffer); this.n = 0; }
    }
    return true;
  }
}
registerProcessor('mic', Mic);`;

export async function startTestCall({ onError, onEnd }) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const input = new AudioContext({ sampleRate: 16000 });
  const output = new AudioContext();
  await input.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' })));
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/test`);
  ws.binaryType = 'arraybuffer';
  const node = new AudioWorkletNode(input, 'mic');
  input.createMediaStreamSource(stream).connect(node);
  node.port.onmessage = (e) => ws.readyState === 1 && ws.send(e.data);

  let at = 0, playing = [], done = false;
  const stop = () => {
    if (done) return;
    done = true;
    ws.close();
    stream.getTracks().forEach((t) => t.stop());
    input.close();
    output.close();
    onEnd?.();
  };
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') {
      const m = JSON.parse(e.data);
      if (m.type === 'flush') { playing.forEach((s) => s.stop()); playing = []; at = 0; }
      if (m.type === 'error') onError?.(m.error);
      return;
    }
    const pcm = new Int16Array(e.data);
    const buffer = output.createBuffer(1, pcm.length, 24000);
    buffer.getChannelData(0).set(Float32Array.from(pcm, (v) => v / 32768));
    const src = output.createBufferSource();
    src.buffer = buffer;
    src.connect(output.destination);
    at = Math.max(at, output.currentTime + 0.05);
    src.start(at);
    at += buffer.duration;
    playing.push(src);
    src.onended = () => (playing = playing.filter((s) => s !== src));
  };
  ws.onclose = stop;
  return stop;
}
