// Minimal SIP user agent over UDP (like MicroSIP): register, call out, receive calls.
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import { isIP } from 'node:net';
import { EventEmitter } from 'node:events';
import * as sip from './message.js';
import { RtpSession } from './rtp.js';

const T1 = 500;
const ALLOW = 'PRACK, INVITE, ACK, BYE, CANCEL, UPDATE, INFO, NOTIFY, OPTIONS';

export class SipCall extends EventEmitter {
  constructor(ua, direction, number) {
    super();
    Object.assign(this, { ua, direction, number, state: 'init', cseq: 1, seq: 1, routeSet: [] });
    this.media = new RtpSession();
  }

  // Dialog route set from Record-Route; with none, fall back to the SIP proxy (like MicroSIP).
  get dialogRoutes() { return this.routeSet.length ? this.routeSet : this.ua.route ? [this.ua.route] : []; }

  // ---- outbound ----
  async dial() {
    const ua = this.ua;
    await this.media.open(...this.ua.rtpRange);
    this.callId = `${sip.token(12)}@agentcall`;
    this.localTag = sip.token(6);
    this.uri = `sip:${encodeURIComponent(this.number).replace(/%2B/g, '+').replace(/%23/g, '#').replace(/%2A/g, '*')}@${ua.domain}`;
    this.from = `${ua.display}<sip:${ua.cfg.username}@${ua.domain}>;tag=${this.localTag}`;
    this.to = `<${this.uri}>`;
    this.sdp = sip.buildSdp(ua.mediaIp, this.media.port, [8, 0, 101]);
    this.state = 'calling';
    this.sendInvite();
  }

  sendInvite(auth) {
    this.branch = 'z9hG4bK' + sip.token();
    const headers = [
      ['Via', this.ua.via(this.branch)], ...this.ua.routeHeader, ['Max-Forwards', 70], ['From', this.from], ['To', this.to],
      ['Call-ID', this.callId], ['CSeq', `${this.cseq} INVITE`], ['Contact', this.ua.contact],
      ...(auth ? [auth] : []),
      ['Allow', ALLOW], ['Supported', '100rel'],
      ['User-Agent', 'AgentCall/1.0'], ['Content-Type', 'application/sdp']
    ];
    this.inviteTx = this.ua.request(sip.build(`INVITE ${this.uri} SIP/2.0`, headers, this.sdp), this.branch, 'INVITE', (res) => this.onInviteResponse(res));
  }

  onInviteResponse(res) {
    if (!res) return this.end('No response from SIP server');
    const to = sip.header(res, 'to');
    if (res.status < 200) {
      this.provisional = true;
      if (this.cancelled) return this.sendCancel();
      if (res.status >= 180 && this.state === 'calling') { this.state = 'ringing'; this.emit('ringing'); }
      if (res.status > 100 && sip.tagOf(to)) {
        // Early media (ringback, "please wait"): open the audio path now, but the agent does not listen yet.
        const early = res.body && sip.parseSdp(res.body);
        if (early) { this.media.setRemote(early); this.media.start(); }
        // Reliable provisional response (IMS networks like BSNL use these): must be acknowledged with PRACK.
        if (/100rel/i.test(sip.header(res, 'require')) && sip.header(res, 'rseq')) this.sendPrack(res);
      }
      return;
    }
    if (res.status < 300) {
      this.remoteTag = sip.tagOf(to);
      this.to = to;
      this.routeSet = [...(res.headers['record-route'] || [])].reverse();
      this.remoteTarget = sip.uriOf(sip.header(res, 'contact') || this.uri);
      const first = !this.ackMessage;
      if (first) {
        const headers = [['Via', this.ua.via('z9hG4bK' + sip.token())], ['Max-Forwards', 70], ...this.dialogRoutes.map((r) => ['Route', r]),
          ['From', this.from], ['To', this.to], ['Call-ID', this.callId], ['CSeq', `${this.cseq} ACK`], ...(this.auth ? [this.auth] : [])];
        this.ackMessage = sip.build(`ACK ${this.remoteTarget} SIP/2.0`, headers);
      }
      this.ua.send(this.ackMessage);
      if (!first) return;
      if (this.cancelled || this.state === 'ended') { this.state = 'active'; return this.hangup(); }
      const remote = sip.parseSdp(res.body);
      this.state = 'active';
      if (!remote) { this.hangup('No common audio codec (need G.711 A-law or u-law)'); return; }
      this.media.setRemote(remote);
      this.media.start();
      this.emit('answered');
      return;
    }
    // Final failure: ACK inside the same transaction.
    this.ua.send(sip.build(`ACK ${this.uri} SIP/2.0`, [['Via', this.ua.via(this.branch)], ...this.ua.routeHeader, ['Max-Forwards', 70], ['From', this.from], ['To', to], ['Call-ID', this.callId], ['CSeq', `${this.cseq} ACK`]]));
    if ((res.status === 401 || res.status === 407) && !this.triedAuth && !this.cancelled) {
      this.triedAuth = true;
      this.cseq = ++this.seq;
      this.authRes = res;
      try { this.auth = this.ua.authHeader(res, 'INVITE', this.uri); } catch (e) { return this.end(e.message); }
      return this.sendInvite(this.auth);
    }
    this.end(this.cancelled ? 'Cancelled' : `${res.status} ${res.reason}`);
  }

  sendPrack(res) {
    const rseq = Number(sip.header(res, 'rseq'));
    if (!rseq || rseq <= (this.lastRseq || 0)) return; // retransmission of one we already acknowledged
    this.lastRseq = rseq;
    const to = sip.header(res, 'to');
    const target = sip.uriOf(sip.header(res, 'contact') || this.uri);
    const routes = (res.headers['record-route'] || []).length ? [...res.headers['record-route']].reverse() : this.ua.route ? [this.ua.route] : [];
    const rack = `${rseq} ${this.cseq} INVITE`;
    const send = (auth) => {
      const seq = ++this.seq, branch = 'z9hG4bK' + sip.token();
      const msg = sip.build(`PRACK ${target} SIP/2.0`, [['Via', this.ua.via(branch)], ['Max-Forwards', 70], ...routes.map((r) => ['Route', r]),
        ['From', this.from], ['To', to], ['Call-ID', this.callId], ['CSeq', `${seq} PRACK`], ['RAck', rack], ...(auth ? [auth] : []), ['User-Agent', 'AgentCall/1.0']]);
      this.ua.request(msg, branch, 'PRACK', (r) => {
        if (r && (r.status === 401 || r.status === 407) && !auth) { try { send(this.ua.authHeader(r, 'PRACK', target)); } catch { /* give up */ } }
      });
    };
    send(this.auth ? this.ua.authHeader(this.authRes, 'PRACK', target) : undefined);
  }

  sendCancel() {
    if (this.cancelSent) return;
    this.cancelSent = true;
    this.ua.request(sip.build(`CANCEL ${this.uri} SIP/2.0`, [['Via', this.ua.via(this.branch)], ...this.ua.routeHeader, ['Max-Forwards', 70], ['From', this.from], ['To', `<${this.uri}>`], ['Call-ID', this.callId], ['CSeq', `${this.cseq} CANCEL`]]), this.branch, 'CANCEL', () => {});
  }

  // ---- inbound ----
  async receive(invite, peer) {
    this.invite = invite;
    this.peer = peer;
    this.callId = sip.header(invite, 'call-id');
    this.localTag = sip.token(6);
    const to = sip.header(invite, 'to'), from = sip.header(invite, 'from');
    this.from = `${to};tag=${this.localTag}`; // our side of the dialog
    this.to = from;
    this.remoteTag = sip.tagOf(from);
    this.routeSet = invite.headers['record-route'] || []; // UAS keeps the order as received
    this.remoteTarget = sip.uriOf(sip.header(invite, 'contact') || from);
    this.remoteSdp = sip.parseSdp(invite.body);
    this.state = 'ringing';
    this.reply(invite, 180, 'Ringing');
    this.giveUp = setTimeout(() => this.reject(480), 60_000);
  }

  reply(req, status, reason, body = '') {
    const to = sip.header(req, 'to');
    const headers = [
      ...(req.headers.via || []).map((v) => ['Via', v]),
      ...(req.headers['record-route'] || []).map((v) => ['Record-Route', v]),
      ['From', sip.header(req, 'from')], ['To', sip.tagOf(to) || status === 100 ? to : `${to};tag=${this.localTag}`],
      ['Call-ID', sip.header(req, 'call-id')], ['CSeq', sip.header(req, 'cseq')], ['Contact', this.ua.contact],
      ['Allow', ALLOW], ['User-Agent', 'AgentCall/1.0'], ...(body ? [['Content-Type', 'application/sdp']] : [])
    ];
    const msg = sip.build(`SIP/2.0 ${status} ${reason}`, headers, body);
    this.lastResponse = msg;
    this.ua.send(msg, this.peer);
    return msg;
  }

  async answer() {
    if (this.state !== 'ringing' || this.direction !== 'inbound') return;
    this.state = 'answering';
    clearTimeout(this.giveUp);
    if (!this.remoteSdp) return this.reject(488);
    await this.media.open(...this.ua.rtpRange);
    if (this.state !== 'answering') return this.media.close(); // caller gave up meanwhile
    this.media.setRemote(this.remoteSdp);
    this.sdp = sip.buildSdp(this.ua.mediaIp, this.media.port, [this.remoteSdp.codec, ...(this.remoteSdp.dtmf ? [101] : [])]);
    const ok = this.reply(this.invite, 200, 'OK', this.sdp);
    this.state = 'active';
    let wait = T1, total = 0;
    const again = () => {
      total += wait;
      if (total > 32_000) return this.hangup('No ACK from caller');
      this.ua.send(ok, this.peer);
      wait = Math.min(wait * 2, 4000);
      this.ackTimer = setTimeout(again, wait);
    };
    this.ackTimer = setTimeout(again, wait);
    this.media.start();
    this.emit('answered');
  }

  reject(code = 486) {
    if (this.direction !== 'inbound' || !['ringing', 'answering'].includes(this.state)) return;
    const reasons = { 480: 'Temporarily Unavailable', 486: 'Busy Here', 488: 'Not Acceptable Here', 603: 'Decline' };
    this.reply(this.invite, code, reasons[code] || 'Declined');
    this.end(code === 480 ? 'Not answered' : 'Rejected');
  }

  // ---- in-dialog ----
  onRequest(req) {
    const m = req.method;
    if (m === 'ACK') { clearTimeout(this.ackTimer); return; }
    if (m === 'CANCEL') {
      this.reply(req, 200, 'OK');
      if (this.state === 'ringing' || this.state === 'answering') {
        this.reply(this.invite, 487, 'Request Terminated');
        this.end('Caller hung up');
      }
      return;
    }
    if (m === 'BYE') { this.reply(req, 200, 'OK'); return this.end('Other side hung up'); }
    if (m === 'UPDATE') {
      // Session refresh or media change from the network. Answer (with our SDP when they sent one) so the call survives.
      const remote = req.body && sip.parseSdp(req.body);
      if (remote && remote.ip !== '0.0.0.0') this.media.setRemote(remote);
      return this.reply(req, 200, 'OK', req.body && this.sdp ? this.sdp : '');
    }
    if (m === 'INVITE') {
      if (sip.header(req, 'cseq') === sip.header(this.invite || req, 'cseq') && this.invite) return this.ua.send(this.lastResponse, this.peer);
      const remote = sip.parseSdp(req.body); // re-INVITE (hold, session refresh, media move)
      if (remote && remote.ip !== '0.0.0.0') this.media.setRemote(remote);
      return this.reply(req, 200, 'OK', this.sdp);
    }
    this.reply(req, 200, 'OK');
  }

  hangup(reason = 'Hung up') {
    if (this.state === 'ended') return;
    if (this.state === 'active') {
      const branch = 'z9hG4bK' + sip.token();
      let byeSeq = ++this.seq;
      const send = (auth) => sip.build(`BYE ${this.remoteTarget} SIP/2.0`, [['Via', this.ua.via(branch + (auth ? 'a' : ''))], ['Max-Forwards', 70], ...this.dialogRoutes.map((r) => ['Route', r]),
        ['From', this.from], ['To', this.to], ['Call-ID', this.callId], ['CSeq', `${byeSeq} BYE`], ...(auth ? [auth] : [])]);
      this.ua.request(send(), branch, 'BYE', (res) => {
        if (res && (res.status === 401 || res.status === 407)) {
          byeSeq = ++this.seq;
          this.ua.request(send(this.ua.authHeader(res, 'BYE', this.remoteTarget)), branch + 'a', 'BYE', () => {});
        }
      });
      return this.end(reason);
    }
    if (this.direction === 'inbound') return this.reject(603);
    this.cancelled = true;
    if (this.provisional) this.sendCancel();
    this.end('Cancelled');
  }

  end(reason) {
    if (this.state === 'ended') return;
    this.state = 'ended';
    clearTimeout(this.ackTimer);
    clearTimeout(this.giveUp);
    this.media.close();
    this.emit('ended', reason);
    // Keep the dialog briefly to absorb retransmissions.
    setTimeout(() => this.ua.calls.delete(this.callId), 32_000).unref();
  }
}

const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|127\.)/.test(ip);

export class SipUA extends EventEmitter {
  constructor(cfg, trace = () => {}) {
    super();
    this.cfg = cfg;
    this.trace = trace; // (text) => void, feeds the SIP log on the Phone line page
    this.calls = new Map();
    this.tx = new Map();
    this.status = { state: 'offline', message: '' };
  }

  get display() { return this.cfg.displayName ? `"${this.cfg.displayName.replace(/["\\\r\n]/g, '')}" ` : ''; }
  get domain() { return this.cfg.domain || this.cfg.server; }
  get contact() { return `<sip:${this.cfg.username}@${this.publicIp}:${this.publicPort};transport=udp>`; }
  get mediaIp() { return this.publicIp; }
  // Like MicroSIP: a configured public address is announced in Via too, not only in Contact and the audio address.
  via(branch) { return `SIP/2.0/UDP ${this.cfg.publicAddress?.trim() || this.localIp}:${this.localPort};branch=${branch};rport`; }

  setStatus(state, message = '') {
    this.status = { state, message };
    this.emit('status', this.status);
  }

  async start() {
    for (const [k, v] of Object.entries(this.cfg)) if (/[\r\n]/.test(String(v))) throw new Error(`Invalid character in SIP ${k}`);
    if (!this.cfg.server || !this.cfg.username) throw new Error('Enter SIP server and username first');
    this.setStatus('connecting', 'Looking up server');
    const proxy = String(this.cfg.proxy || '').trim().replace(/^sips?:/i, '').split(';')[0];
    let host = this.cfg.server.trim(), port = Number(this.cfg.port) || 0;
    this.route = '';
    if (proxy) { // like MicroSIP "SIP Proxy": packets go to the proxy, addresses keep the domain
      const [h, p] = proxy.split(':');
      host = h; port = Number(p) || 0;
      this.route = `<sip:${h}${port ? ':' + port : ''};lr>`;
    }
    if (!port && !isIP(host)) {
      const srv = await dns.resolveSrv(`_sip._udp.${host}`).catch(() => []);
      if (srv.length) { srv.sort((a, b) => a.priority - b.priority || b.weight - a.weight); host = srv[0].name; port = srv[0].port; }
    }
    this.serverPort = port || 5060;
    const addrs = await dns.lookup(host, { all: true, family: 4 });
    this.serverIps = new Set(addrs.map((a) => a.address));
    this.serverIp = addrs[0].address;
    // Calls can also come from other servers of the same provider (domain, registrar, proxy).
    for (const name of new Set([this.cfg.server.trim(), this.domain.trim()])) {
      if (!name || name === host) continue;
      if (isIP(name)) { this.serverIps.add(name); continue; }
      for (const a of await dns.lookup(name, { all: true, family: 4 }).catch(() => [])) this.serverIps.add(a.address);
    }
    this.trace(`-- Server ${host}:${this.serverPort} (${[...this.serverIps].join(', ')})${this.route ? ', proxy route ' + this.route : ''}`);

    this.localIp = await new Promise((res, rej) => {
      const s = dgram.createSocket('udp4');
      s.once('error', rej);
      s.connect(this.serverPort, this.serverIp, () => { const ip = s.address().address; s.close(); res(ip); });
    });
    this.sock = dgram.createSocket('udp4');
    this.sock.on('message', (m, from) => this.onPacket(m, from));
    this.sock.on('error', (e) => this.setStatus('error', e.message));
    const want = Number(this.cfg.localPort) || 0;
    await new Promise((res, rej) => {
      const busy = (e) => {
        this.sock = null;
        rej(new Error(e.code === 'EADDRINUSE' ? `SIP port ${want} is busy. Quit MicroSIP (also from the tray), then try again.` : e.message));
      };
      this.sock.once('error', busy);
      this.sock.bind(want, () => { this.sock.off('error', busy); res(); });
    });
    this.localPort = this.sock.address().port;
    this.trace(`-- Local address ${this.localIp}:${this.localPort}${this.cfg.publicAddress ? ', public address ' + this.cfg.publicAddress : ''}`);
    this.fixedIp = String(this.cfg.publicAddress || '').trim();
    this.publicIp = this.fixedIp || this.localIp;
    this.publicPort = this.localPort;
    this.regCallId = `${sip.token(12)}@agentcall`;
    this.regTag = sip.token(6);
    this.regSeq = 0;
    this.keepalive = setInterval(() => this.send('\r\n\r\n'), 15_000);
    this.register();
  }

  // Never shorter than the minimum the server has told us (423), or every refresh is rejected again.
  get refresh() { return Math.max(60, Number(this.cfg.refresh) || 300, this.minExpires || 0); }
  get rtpRange() { // [first port, number of even ports]
    const start = Number(this.cfg.rtpStart) || 4000, end = Number(this.cfg.rtpEnd) || start + 100;
    const first = start + (start % 2);
    return [first, Math.max(1, Math.floor((end - first) / 2))];
  }
  get routeHeader() { return this.route ? [['Route', this.route]] : []; }

  register(expires = this.refresh, auth, done) {
    if (!this.sock) return;
    clearTimeout(this.regTimer);
    const uri = `sip:${this.domain}`;
    const branch = 'z9hG4bK' + sip.token();
    const aor = `<sip:${this.cfg.username}@${this.domain}>`;
    const msg = sip.build(`REGISTER ${uri} SIP/2.0`, [['Via', this.via(branch)], ...this.routeHeader, ['Max-Forwards', 70],
      ['From', `${this.display}${aor};tag=${this.regTag}`], ['To', aor], ['Call-ID', this.regCallId], ['CSeq', `${++this.regSeq} REGISTER`],
      ['Contact', this.contact], ['Expires', expires], ['Allow', ALLOW], ...(auth ? [auth] : []), ['User-Agent', 'AgentCall/1.0']]);
    this.request(msg, branch, 'REGISTER', (res) => {
      if (!res) { this.setStatus('error', 'Server did not answer. Check server, port and firewall.'); return this.retry(done); }
      if (res.status < 200) return;
      const moved = this.learnAddress(res);
      if (res.status === 401 || res.status === 407) {
        if (auth && !/stale\s*=\s*true/i.test(sip.header(res, 'www-authenticate') + sip.header(res, 'proxy-authenticate'))) {
          this.setStatus('error', 'Wrong username or password'); return this.retry(done);
        }
        try { return this.register(expires, this.authHeader(res, 'REGISTER', uri), done); }
        catch (e) { this.setStatus('error', e.message); return done?.(); }
      }
      if (res.status === 423) {
        this.minExpires = Number(sip.header(res, 'min-expires')) || 600;
        return this.register(this.minExpires, auth, done);
      }
      if (res.status !== 200) {
        const wait = Number(sip.header(res, 'retry-after').match(/\d+/)?.[0]) || 0; // the server says how long to stay away
        this.setStatus('error', `${res.status} ${res.reason}${wait ? `. The server asked us to wait ${wait} s, will retry then. Make sure MicroSIP is fully closed.` : ''}`);
        return this.retry(done, wait ? Math.min(wait, 900) * 1000 + 2000 : 30_000);
      }
      if (expires === 0) return done?.();
      if (moved) return this.register(expires); // re-register with the public address (NAT)
      const granted = Number(sip.header(res, 'contact').match(/expires=(\d+)/)?.[1] || sip.header(res, 'expires')) || expires;
      this.setStatus('registered', `${this.cfg.username}@${this.domain}`);
      this.regTimer = setTimeout(() => this.register(), Math.max(30, Math.min(granted, this.refresh) * 0.8) * 1000);
    });
  }

  retry(done, ms = 30_000) {
    if (done) return done();
    this.regTimer = setTimeout(() => this.register(), ms);
  }

  learnAddress(res) {
    const via = sip.header(res, 'via');
    const ip = this.fixedIp || via.match(/;received=([\d.]+)/)?.[1] || this.publicIp;
    const port = Number(via.match(/;rport=(\d+)/)?.[1]) || this.publicPort;
    const moved = ip !== this.publicIp || port !== this.publicPort;
    this.publicIp = ip;
    this.publicPort = port;
    return moved;
  }

  authHeader(res, method, uri) {
    const proxy = res.status === 407;
    const challenges = res.headers[proxy ? 'proxy-authenticate' : 'www-authenticate'] || [];
    const challenge = challenges.find((c) => !/algorithm="?SHA/i.test(c)) || challenges[0] || '';
    return [proxy ? 'Proxy-Authorization' : 'Authorization', sip.digestAuth(challenge, { user: this.cfg.authUser || this.cfg.username, password: this.cfg.password, method, uri })];
  }

  send(msg, peer) {
    if (!this.sock) return;
    const port = peer?.port || this.serverPort, ip = peer?.address || this.serverIp;
    if (msg !== '\r\n\r\n') this.trace(`>> ${ip}:${port}\n${sip.redact(msg.trimEnd())}`);
    this.sock.send(msg, port, ip, () => {});
  }

  // Client transaction with UDP retransmission.
  request(msg, branch, method, onResponse) {
    const key = `${branch}|${method}`;
    const t = { onResponse, wait: T1, total: 0 };
    const resend = () => {
      t.total += t.wait;
      if (t.total >= 32_000) { this.tx.delete(key); return t.onResponse(null); }
      this.send(msg);
      t.wait = method === 'INVITE' ? t.wait * 2 : Math.min(t.wait * 2, 4000);
      t.timer = setTimeout(resend, t.wait);
    };
    t.timer = setTimeout(resend, t.wait);
    this.tx.set(key, t);
    this.send(msg);
    return t;
  }

  onPacket(buf, from) {
    const msg = sip.parse(buf);
    if (!msg) return;
    // Requests only from our SIP provider (internet scanners send fake INVITEs to open ports). A private
    // provider network (BSNL FTTH VoIP is 10.x) may use several servers, so private sources are accepted too.
    // Responses are matched to our own requests by their random branch, so they are always safe.
    const known = this.serverIps.has(from.address) || (isPrivate(this.serverIp) && isPrivate(from.address));
    this.trace(`<< ${from.address}:${from.port}${!msg.status && !known ? '  (IGNORED: not from your SIP provider)' : ''}\n${sip.redact(buf.toString('utf8').trimEnd())}`);

    if (msg.status) {
      const branch = sip.header(msg, 'via').match(/branch=([^;,\s]+)/)?.[1];
      const method = sip.header(msg, 'cseq').split(/\s+/)[1];
      const key = `${branch}|${method}`;
      const t = this.tx.get(key);
      if (!t) return;
      this.serverIps.add(from.address);
      if (msg.status >= 200) {
        clearTimeout(t.timer);
        // keep INVITE transactions so retransmitted final replies get another ACK
        if (method !== 'INVITE') this.tx.delete(key);
        else setTimeout(() => this.tx.delete(key), 32_000).unref();
        if (method === 'INVITE' && msg.status >= 300) { if (t.done) return; t.done = true; }
      } else if (method === 'INVITE') clearTimeout(t.timer);
      return t.onResponse(msg);
    }

    if (!known) return;
    const peer = { address: from.address, port: from.port };
    const callId = sip.header(msg, 'call-id');
    const call = this.calls.get(callId);
    if (call) return call.onRequest(msg);
    const tmp = new SipCall(this, 'inbound', sip.userOf(sip.header(msg, 'from')) || 'unknown');
    tmp.localTag = sip.token(6);
    tmp.peer = peer;
    if (msg.method === 'OPTIONS' || msg.method === 'NOTIFY') return tmp.reply(msg, 200, 'OK');
    if (msg.method === 'ACK') return;
    if (msg.method !== 'INVITE' || sip.tagOf(sip.header(msg, 'to'))) return tmp.reply(msg, 481, 'Call Does Not Exist');
    this.calls.set(callId, tmp);
    tmp.peer = peer;
    tmp.reply(msg, 100, 'Trying');
    tmp.receive(msg, peer);
    this.emit('incoming', tmp);
  }

  async call(number) {
    if (this.status.state !== 'registered') throw new Error('SIP line is not registered');
    number = String(number).replace(/[\s()-]/g, '');
    if (!/^[+*#\w.]{2,32}$/.test(number)) throw new Error('Invalid phone number');
    const c = new SipCall(this, 'outbound', number);
    return c;
  }

  async startCall(c) {
    await c.dial();
    this.calls.set(c.callId, c);
  }

  async stop() {
    if (!this.sock) return;
    for (const c of this.calls.values()) c.hangup();
    if (this.status.state === 'registered') {
      await Promise.race([new Promise((res) => this.register(0, undefined, res)), new Promise((res) => setTimeout(res, 1500))]);
    }
    clearTimeout(this.regTimer);
    clearInterval(this.keepalive);
    for (const t of this.tx.values()) clearTimeout(t.timer);
    this.tx.clear();
    this.sock.close();
    this.sock = null;
    this.setStatus('offline');
  }
}
