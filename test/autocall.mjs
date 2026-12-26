// Auto-call rules, checked with a fake phone and a fake clock. Run: npm run test:auto
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'agentcall-auto-'));
const { data, upsertContact } = await import('../server/store.js');
const { AutoCall } = await import('../server/autocall.js');
const { addKey } = await import('../server/keys.js');
addKey('test', 'AIza-TEST-000000000000');

let time = new Date('2026-12-14T11:00:00').getTime();
const phone = Object.assign(new EventEmitter(), {
  active: null, dialled: [], sipStatus: () => ({ state: 'registered' }),
  async dial(number, tag) { this.dialled.push({ number, at: time }); this.active = { tag, startedAt: new Date(time).toISOString(), answeredAt: null }; },
  end(reason, answered) { const rec = this.active; this.active = null; if (answered) rec.answeredAt = new Date(time - 30000).toISOString(); this.emit('finished', rec, reason); },
  hangup(reason) { this.end(reason); }
});
const auto = new AutoCall(phone, { now: () => time });
const run = async (seconds) => { for (let i = 0; i < seconds; i++) { time += 1000; await auto.tick(); } };
const untilDial = async () => { const n = phone.dialled.length; for (let i = 0; i < 400 && phone.dialled.length === n; i++) await run(1); assert.equal(phone.dialled.length, n + 1, 'no call was placed'); };
const ids = ['9000000001', '9000000002', '9000000003', '9000000004', '9000000005', '9000000006'].map((n) => upsertContact(n, { name: n }).id);
data().contacts.find((c) => c.id === ids[5]).doNotCall = true;
const pass = (s) => console.log('PASS', s);

assert.throws(() => auto.start({ contactIds: ids, gapMin: 10 }), /shortest gap/);
assert.throws(() => auto.start({ contactIds: ids, from: '07:00' }), /between/);
pass('short gaps and very early hours are refused');
auto.start({ contactIds: ids });
assert.equal(auto.campaign.items.length, 5);
pass('Do Not Call contacts are left out');
await run(1);
assert.equal(phone.dialled.length, 1);
pass('first call starts at once');

phone.end('Agent ended the call', true);
let ended = time;
await run(44);
assert.equal(phone.dialled.length, 1);
await untilDial();
const gap = (phone.dialled[1].at - ended) / 1000;
assert.ok(gap >= 45 && gap <= 301, 'gap ' + gap);
pass(`next call waits a random gap (${gap}s here)`);

await run(47);
assert.equal(auto.campaign.items[1].status, 'no_answer');
pass('ringing stops after 45 seconds');

auto.pause(); await run(400);
assert.equal(phone.dialled.length, 2);
ended = time; auto.resume(); await run(1);
assert.equal(phone.dialled.length, 3, 'gap already passed, so it calls on resume');
pass('pause and resume work');

data().contacts.find((c) => c.id === ids[3]).doNotCall = true;
phone.end('486 Busy Here'); await untilDial();
assert.equal(auto.campaign.items[3].status, 'skipped');
assert.equal(phone.dialled.at(-1).number, '9000000005');
pass('Do Not Call set during a run is respected');

phone.end('Other side hung up', true);
assert.equal(auto.campaign.status, 'finished');
pass('list finishes');

time = new Date('2026-12-14T18:59:58').getTime();
auto.start({ contactIds: ids }); data().lastAutoEnd = 0; auto.campaign.nextAt = null;
time = new Date('2026-12-14T19:00:00').getTime(); await run(60);
assert.match(auto.campaign.message, /Outside calling hours/);
pass('nothing is dialled outside calling hours');

time = new Date('2026-12-15T10:00:00').getTime();
const before = phone.dialled.length;
for (let i = 0; i < 3; i++) { await untilDial(); phone.end('503 Service Unavailable'); }
assert.equal(auto.campaign.status, 'paused');
assert.equal(phone.dialled.length, before + 3);
pass('pauses after 3 line failures');

new AutoCall(new EventEmitter());
data().campaign.status = 'running';
new AutoCall(new EventEmitter());
assert.equal(data().campaign.status, 'paused');
pass('never restarts by itself');
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
process.exit(0);
