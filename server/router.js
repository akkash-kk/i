// Built-in BSNL router fix. When the app starts, or the laptop reconnects after the router comes back,
// it checks for about 5 minutes and then stops:
//   1. internet down  -> presses Apply on the VID_332 (PPPoE) connection, changing nothing
//   2. call path down -> corrects the voice route (10.0.0.0)
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import dgram from 'node:dgram';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { data, save } from './store.js';

const run = promisify(execFile);
const ROUTER = process.env.ROUTER_URL || 'http://192.168.1.1';
const env = (name, d) => Number(process.env[name] ?? d);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sipServer = () => String(data().sip.proxy || '').split(':')[0].trim() || '10.187.10.200';
const config = () => (data().router ||= { username: 'admin', secret: '', gateways: [], failures: 0 });

const lines = [];
let busy = false, onChange = () => {}, callActive = () => false, onFixed = async () => {};
function log(message) {
  lines.push(`${new Date().toLocaleTimeString('en-IN')}  ${message}`);
  if (lines.length > 100) lines.shift();
  console.log('Router:', message);
  onChange();
}

// The password is encrypted by Windows, so only this Windows account can read it.
const powershell = (script, value) => execFileSync('powershell', ['-NoProfile', '-Command', script],
  { env: { ...process.env, ROUTER_VALUE: value }, encoding: 'utf8', windowsHide: true }).trim();
const protect = (text) => process.platform === 'win32'
  ? powershell('ConvertTo-SecureString $env:ROUTER_VALUE -AsPlainText -Force | ConvertFrom-SecureString', text) : text;
const reveal = (secret) => process.platform === 'win32'
  ? powershell('$s = $env:ROUTER_VALUE | ConvertTo-SecureString; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s))', secret) : secret;

export const routerInfo = () => ({ username: config().username, hasPassword: !!config().secret, busy, log: lines.slice(-12) });

export function saveRouter({ username, password }) {
  const c = config();
  c.username = String(username || '').trim() || 'admin';
  if (password) c.secret = protect(String(password));
  if (!c.secret) throw new Error('Enter the router password');
  c.failures = 0;
  save();
  startWindow(0);
}

// Does the BSNL phone server answer a SIP "are you there"?
function sipReplies() {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    const done = (v) => { clearTimeout(t); try { s.close(); } catch { /* closed */ } resolve(v); };
    const t = setTimeout(() => done(false), 3000);
    s.on('error', () => done(false));
    s.on('message', () => done(true));
    const server = sipServer();
    s.connect(5060, server, () => {
      const me = `${s.address().address}:${s.address().port}`, id = Date.now();
      s.send(`OPTIONS sip:${server} SIP/2.0\r\nVia: SIP/2.0/UDP ${me};branch=z9hG4bK${id};rport\r\nMax-Forwards: 70\r\nFrom: <sip:check@${me}>;tag=${id}\r\nTo: <sip:${server}>\r\nCall-ID: ${id}@check\r\nCSeq: 1 OPTIONS\r\nContent-Length: 0\r\n\r\n`);
    });
  });
}

async function pathWorks() {
  if (process.env.CHECK_URL) return (await (await fetch(process.env.CHECK_URL)).text()) === 'ok'; // used by tests
  try { // second hop must be on the voice network (10.x), not the internet gateway
    const { stdout } = await run('tracert', ['-d', '-h', '2', '-w', '1500', sipServer()], { timeout: 60_000, windowsHide: true });
    if (/^\s*2\s.*\s10\.\d+\.\d+\.\d+\s*$/m.test(stdout)) return true;
  } catch { /* try the second check */ }
  return sipReplies();
}

// Can this laptop reach the internet? Two addresses, so one bad site does not count.
async function internetWorks() {
  if (process.env.INTERNET_URL) return (await (await fetch(process.env.INTERNET_URL)).text()) === 'ok'; // used by tests
  const reach = (host) => new Promise((resolve) => {
    const s = net.connect({ host, port: 443 });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(4000, () => done(false));
    s.on('connect', () => done(true));
    s.on('error', () => done(false));
  });
  return (await Promise.all([reach('1.1.1.1'), reach('8.8.8.8')])).some(Boolean);
}

// One router login: fix whatever is broken, then log out.
async function fixOnce(netOk, callsOk) {
  const c = config();
  try { await fetch(ROUTER + '/admin/login.asp', { signal: AbortSignal.timeout(5000) }); }
  catch { log('Router is not reachable yet.'); return; }
  log(`${netOk ? '' : 'Internet is down. '}${callsOk ? '' : 'Call path is broken. '}Logging in to the router.`);

  const { chromium } = await import('playwright-core');
  let browser;
  if (process.env.BROWSER_PATH) browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH });
  else browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' }));
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  let loggedIn = false, applyingWan = false;
  page.on('dialog', (d) => d.accept().catch(() => {}));
  // The only things allowed to be sent to the router: login, logout, the routing form, and Apply on the internet page.
  await page.route('**/*', (route) => {
    const r = route.request(), url = r.url();
    const wanSave = applyingWan && /boaform\/(admin\/)?form\w*(wan|eth|ppp)/i.test(url);
    const allowed = wanSave || /formLogin|formLogout|boaform\/(admin\/)?form\w*rout/i.test(url) || (r.method() === 'GET' && !/\/boaform\//i.test(url));
    if (!allowed) log('Blocked request: ' + url.replace(ROUTER, ''));
    return allowed ? route.continue() : route.fulfill({ status: 204 });
  });

  const frameWith = async (test, arg) => { for (const f of page.frames()) if (await f.evaluate(test, arg).catch(() => false)) return f; return null; };
  async function click(word, where) {
    for (const f of page.frames()) {
      if (where && !where.test(f.url())) continue;
      const hit = await f.evaluate((w) => {
        const all = [...document.body.querySelectorAll('*')].filter((e) => e.getClientRects().length && (e.textContent || '').replace(/\s+/g, ' ').trim() === w);
        all.at(-1)?.click();
        return all.length > 0;
      }, word).catch(() => false);
      if (hit) { await wait(1000); return true; }
    }
    return false;
  }

  async function voiceGateway() {
    await page.goto(ROUTER + '/status_net_connet_info.asp');
    await wait(1000);
    return page.evaluate(() => [...document.querySelectorAll('tr')].map((tr) => [...tr.cells].map((c) => c.textContent.trim()))
      .find((c) => /_VID_1831/.test(c[0] || '') && /^10\.\d+\.\d+\.\d+$/.test(c[1] || ''))?.[1] || '');
  }

  // Open Network > Route > Static Route and return the frame that holds the form.
  async function routePage() {
    await page.goto(ROUTER + '/');
    await wait(1200);
    await click('Network', /top\.asp/i);
    await click('Route', /top\.asp/i);
    await click('Static Route', /left\./i);
    const frame = await frameWith(() => !!document.querySelector('input[value="Add Route"]'));
    if (!frame) throw new Error('Could not find the Static Route page');
    return frame;
  }

  const currentRoute = (frame) => frame.evaluate(() => [...document.querySelectorAll('tr')]
    .map((tr) => [...tr.cells].map((c) => c.textContent.trim())).find((c) => c.includes('10.0.0.0') && c.includes('255.0.0.0'))
    ?.filter((c) => /^\d+\.\d+\.\d+\.\d+$/.test(c))[2] ?? null);

  async function setRoute(gateway) {
    const frame = await routePage();
    const exists = await currentRoute(frame) !== null;
    const ready = await frame.evaluate(({ gateway, exists }) => {
      const rows = [...document.querySelectorAll('tr')];
      const field = (label) => rows.map((tr) => tr.cells).find((c) => c.length === 2 && c[0].textContent.trim().startsWith(label))?.[1].querySelector('input,select');
      if (exists) rows.find((tr) => tr.textContent.includes('10.0.0.0') && tr.querySelector('input[type=radio]'))?.querySelector('input[type=radio]').click();
      const [enable, dest, mask, gw, metric, iface] = ['Enable', 'Destination', 'Subnet Mask', 'Gateway', 'Metric', 'Interface'].map(field);
      const option = iface && [...iface.options].find((o) => /_VID_1831/.test(o.text));
      if (!enable || !dest || !mask || !gw || !metric || !option) return false;
      if (!enable.checked) enable.click();
      dest.value = '10.0.0.0'; mask.value = '255.0.0.0'; gw.value = gateway; metric.value = '0'; iface.value = option.value;
      return true;
    }, { gateway, exists });
    if (!ready) throw new Error('The Static Route page looks different than expected');
    await frame.locator(`input[value="${exists ? 'Update' : 'Add Route'}"]`).click();
    await wait(4000);
  }

  async function internetState() {
    await page.goto(ROUTER + '/status_net_connet_info.asp');
    await wait(1000);
    return page.evaluate(() => {
      const row = [...document.querySelectorAll('tr')].map((tr) => [...tr.cells].map((c) => c.textContent.trim()))
        .find((c) => /_VID_332/.test(c[0] || '') && c.includes('PPPoE'));
      return row ? { up: row.includes('up'), mac: row.find((x) => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(x)) || '?' } : null;
    });
  }

  // Network > Internet: pick the VID_332 connection and press Apply without changing any field.
  async function applyInternet() {
    await page.goto(ROUTER + '/');
    await wait(1200);
    await click('Network', /top\.asp/i);
    await click('Internet', /top\.asp/i);
    await click('Internet', /left\./i);
    const has332 = () => [...document.querySelectorAll('select option')].some((o) => /_VID_332/.test(o.text));
    const frame = await frameWith(has332);
    if (!frame) throw new Error('Could not find the Internet settings page');
    const name = frame.locator('select').filter({ has: frame.locator('option', { hasText: '_VID_332' }) }).first();
    const selected = await name.evaluate((e) => e.options[e.selectedIndex]?.text || '');
    if (!/_VID_332/.test(selected)) {
      await name.selectOption(await name.evaluate((e) => [...e.options].find((o) => /_VID_332/.test(o.text)).value));
      await wait(1500);
    }
    // Refuse to save a half-loaded form: it must show VLAN 332 with a username and password.
    const filled = await frame.evaluate(() => {
      const v = [...document.querySelectorAll('input')];
      return v.some((i) => i.type === 'text' && i.value === '332') && v.some((i) => i.type === 'text' && i.value.includes('@'))
        && v.some((i) => i.type === 'password' && i.value);
    });
    if (!filled) throw new Error('The Internet page did not load fully, so Apply was not pressed');
    const buttons = frame.locator('input[type=submit], input[type=button], button');
    const labels = await buttons.evaluateAll((all) => all.map((b) => (b.value || b.textContent || '').trim()));
    const index = labels.findIndex((l) => /^apply/i.test(l));
    if (index < 0) throw new Error('No Apply button found. Buttons: ' + labels.join(', '));
    applyingWan = true;
    await buttons.nth(index).click();
    await wait(5000);
    applyingWan = false;
  }

  async function fixInternet() {
    let now = await internetState();
    if (!now) throw new Error('Could not read the internet status');
    if (!now.up) { await wait(env('SETTLE_MS', 45_000)); now = await internetState(); } // may still be connecting
    if (now.up) return log(`Router shows internet up (MAC ${now.mac}). Apply not pressed.`);
    log(`Router shows internet down (MAC ${now.mac}). Pressing Apply.`);
    applyingWan = true;
    try { await applyInternet(); } finally { applyingWan = false; }
    for (let i = 0; i < 6; i++) {
      await wait(env('POLL_MS', 10_000));
      const after = await internetState();
      if (after?.up) return log(`FIXED. Internet is up (MAC ${after.mac}).`);
    }
    log('Internet is still down after Apply.');
  }

  async function fixCalls() {
    const current = await voiceGateway();
    const before = await currentRoute(await routePage());
    const known = c.gateways?.length ? c.gateways : ['10.146.64.1', '10.146.160.1', '10.146.192.1'];
    const candidates = [...new Set([current, ...known].filter(Boolean))];
    log(`Route now: ${before ?? 'none'}. Router reports gateway: ${current || 'none'}.`);
    for (const gateway of candidates) {
      if (callActive()) return log('A call started, so the route is left as it is.');
      log(`Trying gateway ${gateway}`);
      await setRoute(gateway);
      if (await pathWorks()) {
        c.gateways = [...new Set([gateway, ...candidates])].slice(0, 6); save();
        return log(`FIXED. Call route now uses ${gateway}.`);
      }
    }
    if (before) await setRoute(before); // put back what was there
    log('No gateway worked. The old route was put back.');
  }

  try {
    await page.goto(ROUTER + '/admin/login.asp');
    await page.fill('#username1', c.username);
    await page.fill('#psd1', reveal(c.secret));
    if (await page.locator('#verification_code').count()) await page.fill('#verification_code', await page.inputValue('#check_code'));
    await page.click('input[value*="Login"]');
    await wait(3000);
    if (await page.locator('#psd1').count()) {
      c.failures = (c.failures || 0) + 1; save();
      throw new Error('Router login did not work. Check the password, or log out of the router website.');
    }
    loggedIn = true;
    if (c.failures) { c.failures = 0; save(); }
    if (!netOk) await fixInternet().catch((e) => log('PROBLEM (internet): ' + e.message.split('\n')[0]));
    if (!(await pathWorks())) await fixCalls();
  } finally {
    if (loggedIn) {
      await page.goto(ROUTER + '/').catch(() => {});
      await wait(1000);
      for (const f of page.frames()) {
        const b = f.locator('input[value="Logout" i], button:has-text("Logout"), a:has-text("Logout")').first();
        if (await b.count().catch(() => 0)) { await b.click({ timeout: 3000 }).catch(() => {}); await wait(1500); break; }
      }
    }
    await browser.close();
  }
}

// One check. Resolves true when internet and calls both work.
async function check() {
  if (callActive()) return false; // never touch the router during a call
  const netOk = await internetWorks(), callsOk = await pathWorks();
  if (netOk && callsOk) return true;
  await fixOnce(netOk, callsOk);
  return (await internetWorks()) && (await pathWorks());
}

// Checks for 5 minutes at most, stopping as soon as everything works.
export async function startWindow(delay = env('START_MS', 30_000)) {
  if (busy || !config().secret) return;
  busy = true;
  try {
    const end = Date.now() + env('WINDOW_MS', 5 * 60_000);
    await wait(delay);
    log('Checking internet and call path.');
    while (Date.now() < end) {
      const ok = await check().catch((e) => { log('PROBLEM: ' + e.message.split('\n')[0]); return false; });
      if (ok) { log('Internet and call path are working. Finished.'); break; }
      if (config().failures >= 3) { log('Stopped: enter the router password again.'); break; }
      await wait(env('RETRY_MS', 45_000));
    }
    await onFixed();
  } catch (e) { log('PROBLEM: ' + e.message.split('\n')[0]); }
  finally { busy = false; onChange(); }
}

// Reads only this laptop's own network addresses (nothing is sent) to notice a reconnect.
const interfaces = () => { try { return Object.values(os.networkInterfaces()); } catch { return []; } }; // Android can refuse this
const addresses = () => interfaces().flat()
  .filter((a) => a && a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => a.address).sort();

export function watchRouter(options) {
  ({ onChange = onChange, callActive = callActive, onFixed = onFixed } = options);
  let previous = addresses();
  setInterval(() => {
    const now = addresses();
    if (now.some((a) => !previous.includes(a))) { log('Network connected again.'); startWindow(); }
    previous = now;
  }, env('WATCH_MS', 5000)).unref();
  startWindow(env('START_MS', 5000));
}
