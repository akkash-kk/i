// Stand-in for Google's Live API so calls can be tested without a key or quota.
import http from 'node:http';
import { WebSocketServer } from 'ws';

export function fakeGemini(port, log) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url.includes(':generateContent')) return res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"summary":"Test summary","outcome":"booked","sentiment":"positive","nextStep":"none"}' }] } }] }));
      res.end('{}');
    });
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, req) => {
    const key = req.headers['x-goog-api-key'];
    log.connections.push(key);
    let heard = 0, loud = 0, step = 0;
    const tone = () => { // 1 second, 440 Hz at 24 kHz
      const b = Buffer.alloc(48000);
      for (let i = 0; i < 24000; i++) b.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 24000)), i * 2);
      return b.toString('base64');
    };
    const send = (o) => ws.readyState === 1 && ws.send(JSON.stringify(o));
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.setup) {
        if (key.includes('NOQUOTA')) return ws.close(1011, 'You exceeded your current quota, please check your plan');
        log.setup = m.setup;
        return send({ setupComplete: {} });
      }
      if (m.realtimeInput?.text) {
        send({ serverContent: { outputTranscription: { text: 'Hello from the agent.' }, modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: tone() } }] } } });
        return send({ serverContent: { turnComplete: true } });
      }
      if (m.realtimeInput?.audio) {
        const pcm = Buffer.from(m.realtimeInput.audio.data, 'base64');
        if (log.dropMid) { log.dropMid = false; return ws.close(1011, 'Resource exhausted: quota exceeded'); }
        heard += pcm.length / 2;
        for (let i = 0; i < pcm.length; i += 2) if (Math.abs(pcm.readInt16LE(i)) > 1000) loud++;
        log.heard = heard; log.loud = loud;
        if (step === 0 && loud > 8000) {
          step = 1;
          send({ serverContent: { inputTranscription: { text: 'I want an appointment.' } } });
          send({ toolCall: { functionCalls: [{ id: '1', name: 'book_appointment', args: { date: log.date, time: '11:00', name: 'Asha', service: 'Demo' } }] } });
        }
        return;
      }
      if (m.toolResponse) {
        const r = m.toolResponse.functionResponses[0];
        log.tools.push(r);
        if (r.name === 'book_appointment' && log.endCall) send({ toolCall: { functionCalls: [{ id: '2', name: 'end_call', args: {} }] } });
      }
    });
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r(server)));
}
