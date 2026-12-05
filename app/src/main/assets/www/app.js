'use strict';
const UI_VER = '62';
/* HG8347R — clean front end for the Huawei HG8347R portal.
   All router traffic goes through the native bridge (window.ONT). */

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MAC_RE = /^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/i;
const IP_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const FORM = { 'Content-Type': 'application/x-www-form-urlencoded' };

/* Minimal QR encoder (byte mode, ECC M, versions 1-10). */
const QR = (function () {
  const ECC = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26], BLK = [-1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5];
  const rawMods = (v) => { let r = (16 * v + 128) * v + 64; if (v >= 2) { const a = Math.floor(v / 7) + 2; r -= (25 * a - 10) * a - 55; if (v >= 7) r -= 36; } return r; };
  const dataCw = (v) => Math.floor(rawMods(v) / 8) - ECC[v] * BLK[v];
  function gfMul(x, y) { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; } return z; }
  function rsDiv(data, deg) {
    const res = new Array(deg).fill(0); const gen = new Array(deg).fill(0); gen[deg - 1] = 1; let root = 1;
    for (let i = 0; i < deg; i++) { for (let j = 0; j < deg; j++) { gen[j] = gfMul(gen[j], root); if (j + 1 < deg) gen[j] ^= gen[j + 1]; } root = gfMul(root, 2); }
    for (const b of data) { const f = b ^ res.shift(); res.push(0); gen.forEach((c, i) => { res[i] ^= gfMul(c, f); }); }
    return res;
  }
  function utf8(s) { return Array.from(unescape(encodeURIComponent(s)), (c) => c.charCodeAt(0)); }
  function make(text) {
    const bytes = utf8(text); let ver = 1;
    for (; ver <= 10; ver++) { const cc = ver < 10 ? 8 : 16; if (4 + cc + bytes.length * 8 <= dataCw(ver) * 8) break; }
    if (ver > 10) throw new Error('Text too long for QR');
    const bits = []; const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1); };
    put(4, 4); put(bytes.length, ver < 10 ? 8 : 16); bytes.forEach((b) => put(b, 8));
    const cap = dataCw(ver) * 8; put(0, Math.min(4, cap - bits.length)); put(0, (8 - bits.length % 8) % 8);
    for (let p = 0xEC; bits.length < cap; p ^= 0xEC ^ 0x11) put(p, 8);
    const data = []; for (let i = 0; i < bits.length; i += 8) { let b = 0; for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j]; data.push(b); }
    const nb = BLK[ver], ec = ECC[ver], raw = Math.floor(rawMods(ver) / 8), shortLen = Math.floor(raw / nb) - ec, nShort = nb - raw % nb;
    const blocks = []; let k = 0;
    for (let i = 0; i < nb; i++) { const len = shortLen + (i < nShort ? 0 : 1); const d = data.slice(k, k + len); k += len; const e = rsDiv(d, ec); if (i < nShort) d.push(0); blocks.push(d.concat(e)); }
    const all = [];
    for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== shortLen || j >= nShort) all.push(b[i]); });
    const n = ver * 4 + 17; const m = Array.from({ length: n }, () => new Array(n).fill(false)), fn = Array.from({ length: n }, () => new Array(n).fill(false));
    const set = (x, y, d) => { m[y][x] = d; fn[y][x] = true; };
    for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    const finder = (cx, cy) => { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)), x = cx + dx, y = cy + dy; if (x >= 0 && x < n && y >= 0 && y < n) set(x, y, d !== 2 && d !== 4); } };
    finder(3, 3); finder(n - 4, 3); finder(3, n - 4);
    if (ver > 1) {
      const na = Math.floor(ver / 7) + 2, step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (na * 2 - 2)) * 2, pos = [6];
      for (let p = n - 7; pos.length < na; p -= step) pos.splice(1, 0, p);
      pos.forEach((px, i) => pos.forEach((py, j) => { if ((i === 0 && j === 0) || (i === 0 && j === na - 1) || (i === na - 1 && j === 0)) return; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(px + dx, py + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }));
    }
    const fmt = (mask) => {
      const dd = (0 << 3) | mask; let r = dd; for (let i = 0; i < 10; i++) r = (r << 1) ^ ((r >>> 9) * 0x537);
      const bitsF = ((dd << 10) | r) ^ 0x5412; const g = (i) => ((bitsF >>> i) & 1) !== 0;
      for (let i = 0; i <= 5; i++) set(8, i, g(i)); set(8, 7, g(6)); set(8, 8, g(7)); set(7, 8, g(8)); for (let i = 9; i < 15; i++) set(14 - i, 8, g(i));
      for (let i = 0; i < 8; i++) set(n - 1 - i, 8, g(i)); for (let i = 8; i < 15; i++) set(8, n - 15 + i, g(i)); set(8, n - 8, true);
    };
    fmt(0);
    if (ver >= 7) {
      let r = ver; for (let i = 0; i < 12; i++) r = (r << 1) ^ ((r >>> 11) * 0x1F25); const bitsV = (ver << 12) | r;
      for (let i = 0; i < 18; i++) { const bt = ((bitsV >>> i) & 1) !== 0, a = n - 11 + i % 3, b = Math.floor(i / 3); set(a, b, bt); set(b, a, bt); }
    }
    const cwBits = []; all.forEach((b) => { for (let i = 7; i >= 0; i--) cwBits.push((b >>> i) & 1); });
    let idx = 0;
    for (let right = n - 1; right >= 1; right -= 2) { if (right === 6) right = 5; for (let v = 0; v < n; v++) for (let j = 0; j < 2; j++) { const x = right - j, up = ((right + 1) & 2) === 0, y = up ? n - 1 - v : v; if (!fn[y][x] && idx < cwBits.length) m[y][x] = cwBits[idx++] === 1; } }
    const apply = (mask) => { for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { let inv; switch (mask) { case 0: inv = (x + y) % 2 === 0; break; case 1: inv = y % 2 === 0; break; case 2: inv = x % 3 === 0; break; case 3: inv = (x + y) % 3 === 0; break; case 4: inv = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break; case 5: inv = x * y % 2 + x * y % 3 === 0; break; case 6: inv = (x * y % 2 + x * y % 3) % 2 === 0; break; default: inv = ((x + y) % 2 + x * y % 3) % 2 === 0; } if (!fn[y][x] && inv) m[y][x] = !m[y][x]; } };
    const penalty = () => {
      let p = 0;
      for (let pass = 0; pass < 2; pass++) for (let a = 0; a < n; a++) { let run = 1; for (let b = 1; b < n; b++) { const c = pass ? m[b][a] : m[a][b], pr = pass ? m[b - 1][a] : m[a][b - 1]; if (c === pr) { run++; if (run === 5) p += 3; else if (run > 5) p++; } else run = 1; } }
      for (let y = 0; y < n - 1; y++) for (let x = 0; x < n - 1; x++) if (m[y][x] === m[y][x + 1] && m[y][x] === m[y + 1][x] && m[y][x] === m[y + 1][x + 1]) p += 3;
      let dark = 0; m.forEach((r) => r.forEach((c) => { if (c) dark++; })); p += (Math.ceil(Math.abs(dark * 20 - n * n * 10) / (n * n)) - 1) * 10;
      return p;
    };
    let best = 0, bp = 1e9;
    for (let mk = 0; mk < 8; mk++) { apply(mk); fmt(mk); const p = penalty(); if (p < bp) { bp = p; best = mk; } apply(mk); }
    apply(best); fmt(best);
    return m;
  }
  function svg(text, px) {
    const m = make(text), n = m.length, q = 4; let d = '';
    m.forEach((r, y) => r.forEach((c, x) => { if (c) d += 'M' + (x + q) + ' ' + (y + q) + 'h1v1h-1z'; }));
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + (n + 2 * q) + ' ' + (n + 2 * q) + '" width="' + (px || 240) + '" height="' + (px || 240) + '" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
  }
  return { make, svg };
})();

/* ------------------------------------------------------------ native bridge */
const cbs = {};
let seq = 0;
window.__cb = (id, res) => { const f = cbs[id]; delete cbs[id]; if (f) f(JSON.parse(res)); };
function native(method, path, headers, body) {
  return new Promise((resolve) => {
    if (!window.ONT) return resolve({ status: 0, body: '', error: 'Not running inside the app' });
    const id = ++seq;
    cbs[id] = resolve;
    ONT.request(id, method, path, JSON.stringify(headers || {}), body || '');
  });
}
const pref = (k, d) => (window.ONT ? ONT.getPref(k, d) : d);
const setPref = (k, v) => window.ONT && ONT.setPref(k, v);
const PV = (t) => '<span class="pv">' + esc(t) + '</span>';
const applyPriv = () => { const on = pref('priv', '0') === '1'; document.documentElement.classList.toggle('priv', on); const b = document.getElementById('priv'); if (b) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); } };
const applyTheme = () => { document.documentElement.setAttribute('data-theme', pref('theme', 'dark')); };
applyTheme();

/* ------------------------------------------------------------ session + api */
let loggedIn = false;
const clean = (t) => String(t || '').replace(/^﻿/, '').trim();

let sessionCookie = '';
async function login() {
  ONT.clearSession();
  sessionCookie = '';
  await native('GET', '/');                       // picks up the first cookie, like a browser
  const tok = clean((await native('POST', '/asp/GetRandCount.asp')).body);
  const user = pref('user', 'root');
  const pass = pref('pass', 'admin');
  const body = 'UserName=' + encodeURIComponent(user) +
    '&PassWord=' + encodeURIComponent(btoa(pass)) +
    '&x.X_HW_Token=' + encodeURIComponent(tok);
  // The portal's own login page sets this cookie with script before posting; without it the router rejects the login.
  const r = await native('POST', '/login.cgi', Object.assign({}, FORM, { Cookie: 'Cookie=body:Language:chinese:id=-1' }), body);
  loggedIn = !!r.sid;
  if (!loggedIn && r.status !== 0) {
    // Don't trust cookie detection alone: ask for a protected page and see if the router answers it.
    const probe = await native('POST', '/html/bbsp/common/GetLanUserDevInfo.asp', {}, '');
    if (probe.status === 200 && /new\s+\w+\s*\(/.test(probe.body || '') && !/UserName|Waiting/i.test(probe.body || '')) { loggedIn = true; return; }
    // Some firmware hands the session id to the page's script instead of a header. Read it from there.
    const txt = r.body || '';
    let m = txt.match(/Cookie\s*=\s*["']?(sid=[^"';\s<]+)/i);
    if (m) sessionCookie = 'Cookie=' + m[1];
    else if ((m = txt.match(/sid[^0-9a-f]{1,6}([0-9a-f]{32,})/i))) sessionCookie = 'Cookie=sid=' + m[1] + ':Language:chinese:id=1';
    loggedIn = !!sessionCookie;
  }
  if (!loggedIn) {
    const snip = (r.body || '').replace(/\s+/g, ' ').slice(0, 500);
    throw new Error(r.status === 0
      ? 'Cannot reach the router at ' + pref('host', '192.168.100.1') + ' (' + (r.error || 'no reply') + ')'
      : 'Login failed: HTTP ' + r.status + (r.location ? ' → ' + r.location : '') + '. Router said: ' + snip + ' || headers: ' + (r.headers || '').slice(0, 400) + ' || ui v' + UI_VER);
  }
}
const looksLoggedOut = (r) => [301, 302, 401, 403].includes(r.status) || /name=["']?UserName/i.test(r.body || '') || /<title>\s*Waiting\.\.\./i.test(r.body || '') || /top\.location\.replace\(\s*pageName/.test(r.body || '');

async function api(method, path, headers, body) {
  if (!loggedIn) await login();
  const withCk = () => Object.assign({}, headers || {}, sessionCookie ? { Cookie: sessionCookie } : {});
  let r = await native(method, path, withCk(), body);
  if (r.status === 0) throw new Error('Cannot reach the router (' + (r.error || 'no reply') + ')');
  if (looksLoggedOut(r)) { await login(); r = await native(method, path, withCk(), body); }
  return r;
}
async function token() { return clean((await api('POST', '/asp/GetRandCount.asp')).body); }
let lastWrite = null;
const plain = (h) => String(h || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const BRH = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36', Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9', 'Upgrade-Insecure-Requests': '1' };
const pageToken = (t) => { const m = /name=["']?onttoken["']?[^>]*value=["']?([0-9a-f]{20,})/i.exec(t) || /value=["']?([0-9a-f]{32})["']?[^>]*name=["']?onttoken/i.exec(t) || /id=["']?hwonttoken["']?[^>]*value=["']?([0-9a-f]{20,})/i.exec(t); return m ? m[1] : ''; };
async function postForm(path, fields) {
  const p = new URLSearchParams();
  Object.keys(fields).forEach((k) => p.append(k, fields[k]));
  const host = pref('host', '192.168.100.1');
  const rf = /[?&]RequestFile=([^&]+)/.exec(path);
  // The router only accepts the token that is printed inside the page the form lives on, so load that page first.
  let tok = '';
  if (rf) tok = pageToken((await api('GET', '/' + rf[1], BRH)).body || '');
  if (!tok) tok = await token();
  p.append('x.X_HW_Token', tok);
  const hdrs = Object.assign({}, BRH, FORM, { Origin: 'http://' + host });
  if (rf) hdrs.Referer = 'http://' + host + '/' + rf[1];
  const body = p.toString();
  const r = await api('POST', path, hdrs, body);
  lastWrite = {
    url: path.replace(/^.*\//, ''), body: body.replace(tok, '<token>'),
    status: r.status, loc: r.location || '', hdrs: (r.headers || '').slice(0, 300), reply: plain(r.body).slice(0, 500) || '(empty reply)',
  };
  return r;
}

/* ------------------------------------------------------------ parsing */
const unesc = (s) => s
  .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/\\(.)/g, '$1');
// The portal returns JS like: new Array(new Thing("a","b"), ..., null). Read it without running it.
function parseObjs(text) {
  const out = [];
  const re = /new\s+(?!Array\b)(\w+)\s*\(((?:[^()"']|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')*)\)/g;
  let m;
  while ((m = re.exec(text))) {
    const f = [];
    const ar = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^,\s][^,]*)/g;
    let a;
    while ((a = ar.exec(m[2]))) f.push(unesc(a[1] !== undefined ? a[1] : a[2] !== undefined ? a[2] : a[3].trim()));
    out.push({ type: m[1], f });
  }
  return out;
}

/* ------------------------------------------------------------ data */
const MF = '/html/bbsp/macfilter/';
let blockedMacs = [];

async function loadBlocked() {
  const r = await api('GET', MF + 'macfilter.asp');
  const list = [];
  parseObjs(r.body).forEach((o) => {
    const mac = o.f.find((x) => MAC_RE.test(x));
    if (mac) list.push({ mac: mac.toLowerCase(), domain: o.f.find((x) => /^InternetGatewayDevice\./.test(x)) || '' });
  });
  blockedMacs = list;
  return list;
}

async function loadDevices() {
  const [dev, dhcp] = await Promise.all([
    api('POST', '/html/bbsp/common/GetLanUserDevInfo.asp'),
    api('POST', '/html/bbsp/common/GetLanUserDhcpInfo.asp'),
  ]);
  const byKey = {};
  const list = [];
  const get = (mac, ip) => {
    const key = (mac || ip).toLowerCase();
    let d = byKey[key];
    if (!d) { d = byKey[key] = { mac: null, ip: null, name: '', status: '', portType: '', port: '', ipType: '', devType: '', time: '', other: [] }; list.push(d); }
    d.mac = d.mac || mac || null; d.ip = d.ip || ip || null;
    return d;
  };
  const dash = (x) => (x && x !== '--' ? x : '');
  // Field order comes from the router's own USERDevice(...) definition.
  parseObjs(dev.body).forEach((o) => {
    if (o.type !== 'USERDevice') return;
    const f = o.f;
    const mac = MAC_RE.test(f[2] || '') ? f[2] : null, ip = IP_RE.test(f[1] || '') ? f[1] : null;
    if (!mac && !ip) return;
    const d = get(mac, ip);
    d.port = dash(f[3]); d.ipType = dash(f[4]); d.devType = dash(f[5]); d.status = dash(f[6]);
    d.portType = dash(f[7]); d.time = dash(f[8]); d.name = dash(f[9]);
  });
  // The DHCP list: pick up anything the first list didn't have (e.g. devices not currently connected).
  parseObjs(dhcp.body).forEach((o) => {
    const mac = o.f.find((x) => MAC_RE.test(x)), ip = o.f.find((x) => IP_RE.test(x));
    if (!mac && !ip) return;
    const d = get(mac, ip);
    o.f.forEach((x) => {
      if (x && x !== d.mac && x !== d.ip && !/^InternetGatewayDevice/.test(x) && x !== '--' && !d.other.includes(x) && !/^-?\d+$/.test(x)) d.other.push(x);
    });
    if (!d.name) d.name = d.other.find((x) => /[a-z]/i.test(x) && !/^[0-9a-f:.-]+$/i.test(x) && !/^(dhcp|static|lan\d*|ssid\d*|wifi)$/i.test(x)) || '';
  });
  list.forEach((d) => { d.online = /^(online|active)$/i.test(d.status); });
  // The device table lags by minutes. The Wi-Fi association list is live, so use it for Wi-Fi devices.
  try {
    const live = await assocMacs();
    if (live.ok) list.forEach((d) => { if (d.mac && (isWireless(d) || live.includes(d.mac.toLowerCase()))) d.online = live.includes(d.mac.toLowerCase()); });
  } catch (e) { /* fall back to the router's table */ }
  return list;
}

async function blockMac(mac) {
  return postForm(MF + 'add.cgi?x=InternetGatewayDevice.X_HW_Security.MacFilter&RequestFile=html/bbsp/macfilter/macfilter.asp',
    { 'x.SourceMACAddress': mac });
}
async function unblockMac(mac) {
  // Request copied from the router's own Delete button (captured in the old portal).
  const list = await loadBlocked();
  const e = list.find((x) => x.mac === mac.toLowerCase());
  if (!e || !e.domain) throw new Error('That MAC is not in the router\'s filter list');
  const f = {};
  f[e.domain] = '';
  return postForm(MF + 'del.cgi?x=InternetGatewayDevice.X_HW_Security.MacFilter&RequestFile=html/bbsp/macfilter/macfilter.asp', f);
}
function filterState(body) {
  const e = /var\s+enableFilter\s*=\s*['"](\d*)['"]/.exec(body || '');
  const m = /var\s+Mode\s*=\s*['"](\d*)['"]/.exec(body || '');
  return { on: e ? e[1] === '1' : null, mode: m ? m[1] : null };
}
const stateText = (st) => st.on === null ? 'unknown' : (st.on ? 'ON' : 'OFF') + (st.mode === '0' ? ' · blocklist' : st.mode === '1' ? ' · allowlist' : '');
const FURL = MF + 'set.cgi?x=InternetGatewayDevice.X_HW_Security&RequestFile=html/bbsp/macfilter/macfilter.asp';

/* ------------------------------------------------------------ ui helpers */
let current = 'home';
const TITLES = { home: 'Home', devices: 'Devices', wifi: 'Wi-Fi', block: 'Blocking', tools: 'More', blocktools: 'Blocking tools', settings: 'Router settings', setcat: 'Router settings' };
const views = {};
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const jget = (k, d) => { try { return JSON.parse(pref(k, '')) || d; } catch (e) { return d; } };
const jset = (k, v) => setPref(k, JSON.stringify(v));

function toast(msg, ms) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, ms || 2800);
}
function sheet(html) { $('#panel').innerHTML = '<div class="grab"></div>' + html; $('#sheet').hidden = false; }
function closeSheet() { $('#sheet').hidden = true; }
$('#sheet .scrim').onclick = closeSheet;
window.onBack = () => { if (!$('#sheet').hidden) closeSheet(); else if (current !== 'home') go('home'); else ONT.exit(); };
const showBannerIfPending = () => { try { if (window.ONT && ONT.getPref('uiPending', '0') === '1') $('#banner').hidden = false; } catch (e) {} };
window.onUiUpdated = showBannerIfPending;
window.onUiStatus = () => { showBannerIfPending(); const el = $('#uistat'); if (el) el.textContent = ONT.getPref('uiStatus', 'not checked yet'); };
setInterval(showBannerIfPending, 2000);
$('#reload').onclick = () => { try { ONT.ackUi(); } catch (e) {} location.reload(); };
$('#refresh').onclick = () => go(current);
$('#priv').onclick = () => { setPref('priv', pref('priv', '0') === '1' ? '0' : '1'); applyPriv(); toast(pref('priv', '0') === '1' ? 'Details hidden' : 'Details shown', 1600); };
applyPriv();
document.querySelectorAll('#tabs button').forEach((b) => { b.onclick = () => go(b.dataset.t); });

let navId = 0;
function go(tab) {
  current = tab;
  const my = ++navId;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === (/^(blocktools|settings|setcat)$/.test(tab) ? 'tools' : tab)));
  $('#view').classList.remove('go');
  $('#title').textContent = TITLES[tab];
  $('#sub').textContent = '';
  $('#view').innerHTML = '<div class="empty"><span class="spin"></span></div>';
  views[tab](() => my === navId).then(() => { if (my === navId) { const v = $('#view'); v.classList.remove('go'); void v.offsetWidth; v.classList.add('go'); v.scrollTop = 0; } }).catch((e) => {
    if (my !== navId) return;
    $('#view').innerHTML = '<div class="card pad"><b class="err">Something went wrong</b><div class="sm" style="margin-top:6px">' +
      esc(e.message || e) + '</div><div style="margin-top:14px"><button class="b" id="retry">Try again</button></div></div>';
    $('#retry').onclick = () => go(tab);
  });
}
const copyText = (t) => { if (window.ONT && ONT.copy) ONT.copy(t); else if (navigator.clipboard) navigator.clipboard.writeText(t); toast('Copied'); };
const getNicks = () => jget('nicks', {});
const ipNum = (ip) => (ip || '').split('.').reduce((a, x) => a * 256 + (+x || 0), 0);
const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip);


/* ------------------------------------------------------------ connection history */
// Recorded only while the app is open (it checks every minute). Kept on this phone.
function recordPresence(list) {
  const h = jget('conn', {}), now = Date.now(); let ch = false;
  list.forEach((d) => {
    if (!d.mac) return; const k = d.mac.toLowerCase(), a = h[k] || (h[k] = []), last = a.length ? a[a.length - 1] : null, on = d.online ? 1 : 0;
    if (!last) { if (on) { a.push([now, 1]); ch = true; } } else if (last[1] !== on) { a.push([now, on]); if (a.length > 120) a.splice(0, a.length - 120); ch = true; }
  });
  if (ch) jset('conn', h);
}
const fmtDur = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? '<1 min' : m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + (m % 60 ? m % 60 + ' min' : ''); };
const fmtTime = (ts) => { const d = new Date(ts), t = new Date(), hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); return d.toDateString() === t.toDateString() ? 'Today ' + hm : d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' + hm; };
function historyHtml(mac) {
  const a = (jget('conn', {})[(mac || '').toLowerCase()] || []);
  if (!a.length) return '<div class="sm">No history yet. The app records when this device joins and leaves while the app is open.</div>';
  const rows = []; let todayMs = 0; const t0 = new Date(); t0.setHours(0, 0, 0, 0);
  for (let i = 0; i < a.length; i++) {
    if (a[i][1] === 1) { const end = i + 1 < a.length ? a[i + 1][0] : Date.now(); const st = Math.max(a[i][0], t0.getTime()); if (end > st) todayMs += end - st; rows.push({ s: a[i][0], e: i + 1 < a.length ? a[i + 1][0] : 0 }); }
  }
  return '<div class="kv"><span>Online today</span><span>' + fmtDur(todayMs) + '</span></div>' +
    rows.slice(-8).reverse().map((r) => '<div class="kv"><span>' + fmtTime(r.s) + '</span><span>' + (r.e ? fmtDur(r.e - r.s) : 'online now') + '</span></div>').join('') +
    '<div class="sm" style="margin-top:6px">Only times while this app was open are recorded.</div>';
}

/* ------------------------------------------------------------ timed blocks */
async function sweepTimers() {
  const t = jget('timers', {});
  const due = Object.keys(t).filter((m) => t[m] <= Date.now());
  if (!due.length) return;
  for (const m of due) {
    try { await unblockAny(m); } catch (e) { /* not in the list any more */ }
    delete t[m];
  }
  jset('timers', t);
}
const left = (ts) => { const m = Math.max(1, Math.round((ts - Date.now()) / 60000)); return m >= 60 ? Math.round(m / 6) / 10 + ' h left' : m + ' min left'; };

/* ------------------------------------------------------------ network health */
async function pingOnce() {
  const t0 = performance.now();
  const c = new AbortController(); const to = setTimeout(() => c.abort(), 2500);
  try { await fetch('https://www.gstatic.com/generate_204?' + Date.now(), { mode: 'no-cors', cache: 'no-store', signal: c.signal }); return performance.now() - t0; }
  catch (e) { return null; } finally { clearTimeout(to); }
}
async function pingTest() {
  const v = (await Promise.all([pingOnce(), pingOnce(), pingOnce(), pingOnce()])).filter((x) => x != null);
  if (!v.length) return { ok: false };
  const avg = v.reduce((a, b) => a + b, 0) / v.length;
  return { ok: true, ms: Math.round(avg), jitter: Math.round(Math.max(...v) - Math.min(...v)), lost: 4 - v.length };
}
const OPTIC_PATHS = ['/html/amp/opticinfo/opticinfo.asp', '/html/ssmp/opticinfo/opticinfo.asp', '/html/status/opticinfo.asp'];
async function readOptical() {
  const known = pref('opticPath', '');
  const paths = known ? [known] : OPTIC_PATHS;
  for (const p of paths) {
    try {
      const r = await api('GET', p);
      if (r.status !== 200) continue;
      const all = parseObjs(r.body).filter((x) => /optic/i.test(x.type) && !/OLT/i.test(x.type));
      const o = all.find((x) => x.type === 'stOpticInfo') || all[0];
      if (!o) continue;
      setPref('opticPath', p);
      const nums = o.f.filter((x) => !/^InternetGatewayDevice/.test(x)).map((x) => ({ raw: x, n: parseFloat(x) })).filter((x) => isFinite(x.n));
      const rxI = nums.findIndex((x) => x.n < -3 && x.n > -45);
      const rx = rxI >= 0 ? nums[rxI] : null;
      const rest = nums.filter((_, i) => i !== rxI);
      return { rx, tx: rest[0] || null, others: rest.slice(1), fields: o.f, path: p };
    } catch (e) { /* try next */ }
  }
  return null;
}
const rxVerdict = (v) => v > -8 ? ['Too strong', 'warn', 100] : v >= -25 ? ['Good', 'ok', 100 - Math.max(0, (-v - 8) * 2)] : v >= -27.5 ? ['Marginal', 'warn', 25] : ['Weak', 'bad', 10];
function spark(vals) {
  if (vals.length < 2) return '';
  const w = 300, h = 44, lo = Math.min(...vals) - 1, hi = Math.max(...vals) + 1;
  const pts = vals.map((v, i) => (i * w / (vals.length - 1)).toFixed(1) + ',' + (h - (v - lo) / (hi - lo) * h).toFixed(1)).join(' ');
  return '<svg class="spark" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none"><polyline points="' + pts + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>';
}
async function speedTest(onProgress) {
  const c = new AbortController(); const to = setTimeout(() => c.abort(), 9000);
  const t0 = performance.now(); let bytes = 0;
  try {
    const r = await fetch('https://speed.cloudflare.com/__down?bytes=40000000', { cache: 'no-store', signal: c.signal });
    const rd = r.body.getReader();
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      bytes += value.length;
      onProgress((bytes * 8 / 1e6) / ((performance.now() - t0) / 1000));
    }
  } catch (e) { if (!bytes) throw e; } finally { clearTimeout(to); }
  return (bytes * 8 / 1e6) / ((performance.now() - t0) / 1000);
}

/* ------------------------------------------------------------ home */
views.home = async function (alive) {
  sweepTimers().catch(() => {});
  $('#view').innerHTML = '<div class="empty"><span class="spin"></span></div>';
  const netP = pingTest();
  const [opt, devs, mf] = await Promise.all([
    readOptical().catch(() => null),
    loadDevices().catch(() => []),
    api('GET', WF + 'wlanmacfilter.asp').then((r) => filterState(r.body)).catch(() => ({ on: null })),
  ]);
  if (!alive()) return;
  const hist = jget('hist', []);
  hist.push({ t: Date.now(), rx: opt && opt.rx ? opt.rx.n : null, ms: null });
  jset('hist', hist.slice(-80));
  const net = { ok: null };
  const rxs = hist.map((h) => h.rx).filter((x) => x != null);
  const online = devs.filter((d) => d.online).length;
  const quality = ['Checking…', 'var(--mut)'];
  $('#sub').textContent = 'Updated ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  let optHtml;
  if (opt && opt.rx) {
    const [vt, vc, pct] = rxVerdict(opt.rx.n);
    optHtml = '<div class="card pad"><h2>Fibre signal</h2>' +
      '<div style="display:flex;justify-content:space-between;align-items:baseline"><div style="font-size:34px;font-weight:700;letter-spacing:-.03em">' + esc(opt.rx.raw) + ' <span style="font-size:15px;color:var(--mut);font-weight:500">dBm</span></div><span class="chip ' + vc + '" style="margin:0">' + vt + '</span></div>' +
      '<div class="bar"><i style="width:' + pct + '%;background:var(--' + (vc === 'ok' ? 'ok' : vc === 'warn' ? 'warn' : 'bad') + ')"></i></div>' +
      '<div class="sm">Received power. Between −8 and −25 is healthy.</div>' +
      (opt.tx ? '<div class="kv" style="margin-top:12px"><span>Transmit power</span><span>' + esc(opt.tx.raw.trim()) + ' dBm</span></div>' : '') +
      opt.others.slice(0, 3).map((x, i) => '<div class="kv"><span>' + ['Voltage', 'Temperature', 'Bias current'][i] + '</span><span>' + esc(x.raw.trim()) + ' ' + ['mV', '°C', 'mA'][i] + '</span></div>').join('') +
      (rxs.length > 2 ? '<div style="color:var(--ink)">' + spark(rxs) + '</div><div class="sm">Last ' + rxs.length + ' checks</div>' : '') + '</div>';
  } else {
    optHtml = '<div class="card pad"><h2>Fibre signal</h2><div class="sm">Could not find the optical page on this router. Open More → Scan router pages and send me the result.</div></div>';
  }
  $('#view').innerHTML =
    '<div class="hero"><div class="lab">Internet</div><div class="big"><span class="dot" style="background:' + quality[1] + '"></span>' + quality[0] + '</div>' +
    '<div class="s2" id="hs2">Router data loaded. Checking the internet…</div></div>' +
    '<div class="tiles"><div class="tile" data-go="devices"><div class="lab">Online</div><div class="v">' + online + '</div><div class="sm">of ' + devs.length + ' known</div></div>' +
    '<div class="tile" data-go="block"><div class="lab">Blocking</div><div class="v">' + (mf.on === null ? '—' : mf.on ? 'On' : 'Off') + '</div><div class="sm">' + (mf.on ? (mf.mode === '1' ? 'allowlist' : 'blocklist') : 'filter') + '</div></div></div>' +
    optHtml +
    '<div class="card pad"><h2>Speed</h2><div id="spd" style="font-size:34px;font-weight:700;letter-spacing:-.03em">—</div><div class="sm" id="spds">Measures download speed from this phone.</div>' +
    '<div style="margin-top:14px"><button class="b soft full" id="spdgo">Run speed test</button></div></div>' +
    '<div class="card pad"><h2>Restart</h2><div class="sm">Reboots the router. Everything is offline for about two minutes.</div><div style="margin-top:14px"><button class="b soft full" id="rb">Restart router…</button></div></div>';
  document.querySelectorAll('[data-go]').forEach((t) => { t.onclick = () => go(t.dataset.go); });
  netP.then((n) => {
    if (!alive()) return;
    const big = document.querySelector('.hero .big'), s2 = $('#hs2'); if (!big || !s2) return;
    const q = !n.ok ? ['No internet', 'var(--bad)'] : n.ms > 150 || n.lost ? ['Unstable', 'var(--warn)'] : ['Connected', 'var(--ok)'];
    big.innerHTML = '<span class="dot" style="background:' + q[1] + '"></span>' + q[0];
    s2.textContent = n.ok ? n.ms + ' ms' + (n.jitter > 40 ? ' · jittery' : '') + (n.lost ? ' · ' + n.lost + ' of 4 lost' : '') : 'Router works without internet; this only checks from your phone';
    const h = jget('hist', []); if (h.length && n.ok) { h[h.length - 1].ms = n.ms; jset('hist', h); }
  });
  $('#spdgo').onclick = async () => {
    const b = $('#spdgo'); b.disabled = true; b.textContent = 'Testing…';
    try {
      const v = await speedTest((x) => { $('#spd').innerHTML = x.toFixed(1) + ' <span style="font-size:15px;color:var(--mut);font-weight:500">Mbps</span>'; });
      $('#spds').textContent = 'Download. Wi-Fi distance and other devices affect this.';
      $('#spd').innerHTML = v.toFixed(1) + ' <span style="font-size:15px;color:var(--mut);font-weight:500">Mbps</span>';
    } catch (e) { $('#spds').textContent = 'Test failed: ' + (e.message || e); }
    b.disabled = false; b.textContent = 'Run again';
  };
  $('#rb').onclick = restartRouter;
};


/* ---- Wi-Fi MAC filter: the one that controls Wi-Fi clients (names read from the router's own wlanmacfilter page) */
const WF = '/html/bbsp/wlanmacfilter/';
const WFR = 'RequestFile=html/bbsp/wlanmacfilter/wlanmacfilter.asp';
const WFURL = WF + 'set.cgi?x=InternetGatewayDevice.X_HW_Security&' + WFR;
async function loadWBlocked() {
  const r = await api('GET', WF + 'wlanmacfilter.asp');
  const list = [];
  parseObjs(r.body).forEach((o) => {
    const mac = o.f.find((x) => MAC_RE.test(x)), dom = o.f.find((x) => /WLANMacFilter\.\d+$/.test(x));
    if (mac && dom) list.push({ mac: mac.toLowerCase(), domain: dom, f: o.f });
  });
  return { list, st: filterState(r.body), body: r.body };
}
async function wlanTargets() {
  const l = await api('GET', '/html/amp/common/wlan_list.asp');
  return parseObjs(l.body).filter((o) => o.type === 'stWlanInfo').map((o) => {
    const m = /WLANConfiguration\.(\d+)$/.exec(o.f[0] || '');
    return m ? { idx: +m[1], domain: o.f[0], ssid: o.f[2] || '', on: o.f[1] !== '0' } : null;
  }).filter((x) => x && x.on);
}
// What the router wants in the SSID field is not written anywhere obvious, so try the likely forms and keep the one that sticks.
// The router's own page builds this value as 'SSID-' + the network number.
const ssidForms = (t) => ({ dash: 'SSID-' + t.idx, dash0: 'SSID-' + (t.idx - 1), domain: t.domain, ath: 'ath' + (t.idx - 1), idx: String(t.idx), name: t.ssid });
async function wAdd(mac) {
  const targets = await wlanTargets();
  if (!targets.length) throw new Error('No Wi-Fi network found on the router');
  const key = mac.toLowerCase();
  const order = ['dash', 'dash0', 'domain', 'ath', 'idx', 'name'];
  const saved = pref('ssidForm', '');
  if (saved && order.includes(saved)) order.splice(order.indexOf(saved), 1), order.unshift(saved);
  const have = async () => (await loadWBlocked()).list.filter((x) => x.mac === key).length;
  let before = await have(), used = '';
  const first = targets[0];
  for (const form of used ? [used] : order) {
    await postForm(WF + 'add.cgi?x=InternetGatewayDevice.X_HW_Security.WLANMacFilter&' + WFR, { 'x.SourceMACAddress': mac, 'x.SSIDName': ssidForms(first)[form], 'x.Enable': '1' });
    await sleep(1200);
    const n = await have();
    if (n > before) { used = form; before = n; break; }
  }
  if (!used) return { ok: false };
  setPref('ssidForm', used);
  for (const t of targets.slice(1)) {
    await postForm(WF + 'add.cgi?x=InternetGatewayDevice.X_HW_Security.WLANMacFilter&' + WFR, { 'x.SourceMACAddress': mac, 'x.SSIDName': ssidForms(t)[used], 'x.Enable': '1' });
    await sleep(900);
  }
  return { ok: true, form: used };
}
const wRemove = (domain) => postForm(WF + 'del.cgi?x=InternetGatewayDevice.X_HW_Security.WLANMacFilter&' + WFR, { [domain]: '' });
async function setWFilter(mode) { // 'off' | 'block' | 'allow'
  const f = mode === 'off' ? { 'x.WlanMacFilterRight': '0', 'x.WlanMacFilterPolicy': '0', 'x.MacFilterRight': '0' } : { 'x.WlanMacFilterPolicy': mode === 'allow' ? '1' : '0', 'x.WlanMacFilterRight': '1', 'x.MacFilterRight': '0' }; // the router's own page also sends MacFilterRight=0 when it turns the Wi-Fi filter on
  await postForm(WFURL, f); await sleep(1500);
  return filterState((await api('GET', WF + 'wlanmacfilter.asp')).body);
}
async function assocMacs() {
  const r = await api('POST', '/html/amp/wlaninfo/getassociateddeviceinfo.asp', Object.assign({}, BRH, FORM), '');
  const out = []; (r.body || '').replace(/stAssociatedDevice\("[^"]*","([0-9a-f:]{17})"/gi, (m, x) => { out.push(x.toLowerCase()); return m; });
  out.ok = /new\s+Array\(/.test(r.body || '');
  return out;
}
// The router's MAC filters stop a device joining but do not drop one that is already connected. Restarting the Wi-Fi radio drops everyone; the blocked device then cannot rejoin.
async function kickWifi(mac) {
  const key = mac.toLowerCase();
  const before = await assocMacs().catch(() => []);
  if (!before.includes(key)) return { was: false, gone: true };
  const c = await chanRead(); if (!c.name || !c.pw) throw new Error('Could not read the Wi-Fi name and password, so Wi-Fi was not restarted');
  const wb = await api('GET', '/html/amp/wlanbasic/WlanBasic.asp', BRH);
  const m = encSeen(wb.body); const enc = /AES only/.test(m) ? 'AESEncryption' : /TKIP only/.test(m) ? 'TKIPEncryption' : 'TKIPandAESEncryption';
  await writeWifi(c.name, c.pw, enc, { 'w.Standard': c.std && /^11/.test(c.std) ? c.std : '11bgn' });
  let now = null;
  for (let i = 0; i < 6 && now === null; i++) { await sleep(5000); try { const l = await assocMacs(); if (l.ok !== false) now = l; } catch (e) { /* radio still restarting */ } }
  return { was: true, gone: now ? !now.includes(key) : null };
}
// Per-device Wi-Fi link report: the signal and speed the ROUTER sees for each connected device.
async function sigReport() {
  const pg = await api('GET', '/html/amp/wlaninfo/wlaninfo.asp', BRH);
  const fm = /function\s+stAssociatedDevice\s*\(([^)]*)\)/.exec(pg.body || ''); const names = fm ? fm[1].split(',').map((x) => x.trim()) : [];
  const out = []; const nm = {}; try { (await loadDevices()).forEach((d) => { if (d.mac) nm[d.mac.toLowerCase()] = d.name || ''; }); } catch (e) { /* optional */ }
  for (let k = 0; k < 3; k++) {
    const r = await api('POST', '/html/amp/wlaninfo/getassociateddeviceinfo.asp', Object.assign({}, BRH, FORM), '');
    const recs = parseObjs(r.body || '').filter((o) => o.type === 'stAssociatedDevice' && /^[0-9a-f:]{17}$/i.test(o.f[1] || ''));
    recs.forEach((o) => { const m = (o.f[1] || '').toLowerCase(); out.push((k ? 'again ' : '') + (nm[m] || '?') + ' ' + m + ': ' + o.f.slice(1).map((v, i) => (names[i + 1] || 'f' + (i + 1)) + '=' + v).join(' ')); });
    if (k < 2) { out.push('--'); await sleep(4000); }
  }
  return 'UI ' + UI_VER + ' · ' + new Date().toString() + '\nFields: ' + (names.join(', ') || 'unknown') + '\n\n' + out.join('\n');
}


/* ---- Internet cut-off by parental control (page parentalctrlmac). Binds a device MAC to template 1, which only allows a tiny time window. Works at once, device stays on Wi-Fi. Requests copied from the router's own portal. */
const PCM = '/html/bbsp/parentalctrl/';
const PCR = 'RequestFile=html/bbsp/parentalctrl/parentalctrlmac.asp';
async function pcList() {
  const r = await api('GET', PCM + 'parentalctrlmac.asp');
  const out = [];
  parseObjs(r.body || '').forEach((o) => {
    const d = (o.f[0] || '');
    if (!/ParentalCtrl\.MAC\.\d+\.?$/.test(d)) return;
    const mac = (o.f.find((x) => MAC_RE.test(x)) || '').toLowerCase();
    if (mac) out.push({ domain: d.replace(/\.?$/, '.'), mac });
  });
  if (!out.length) { const re = /(InternetGatewayDevice\.X_HW_Security\.ParentalCtrl\.MAC\.\d+)\.?[^)]*?([0-9a-f]{2}(?::[0-9a-f]{2}){5})/gi; let m; while ((m = re.exec(r.body || ''))) out.push({ domain: m[1] + '.', mac: m[2].toLowerCase() }); }
  return out;
}
async function pcBind(mac) {
  if ((await pcList()).some((x) => x.mac === mac.toLowerCase())) return true;
  await postForm(PCM + 'add.cgi?x=InternetGatewayDevice.X_HW_Security.ParentalCtrl.MAC&' + PCR, { 'x.MACAddress': mac.toLowerCase(), 'x.Description': 'Blocked', 'x.TemplateInst': '1' });
  await sleep(1200);
  return (await pcList()).some((x) => x.mac === mac.toLowerCase());
}
async function pcUnbind(mac) {
  let n = 0;
  for (let i = 0; i < 4; i++) {
    const e = (await pcList()).find((x) => x.mac === mac.toLowerCase()); if (!e) break;
    await postForm(PCM + 'del.cgi?' + PCR, { [e.domain]: '' }); await sleep(1200); n++;
  }
  return n;
}

async function unblockAny(mac) {
  const key = mac.toLowerCase(); let did = false;
  const w = await loadWBlocked();
  for (const e of w.list.filter((x) => x.mac === key)) { await wRemove(e.domain); did = true; await sleep(700); }
  const l = await loadBlocked().catch(() => []);
  if (l.some((x) => x.mac === key)) { await unblockMac(mac); did = true; }
  let pcErr = '';
  try { if (await pcUnbind(mac)) did = true; } catch (e) { pcErr = e.message; }
  const left = await pcList().catch(() => []);
  if (left.some((x) => x.mac === key)) {
    const det = 'UI ' + UI_VER + ' · cut-off not removed · ' + new Date().toString() + '\n' + (pcErr ? 'Error: ' + pcErr + '\n' : '') + 'Last request: ' + (lastWrite ? JSON.stringify(lastWrite) : 'none');
    try { if (window.ONT && ONT.copy) ONT.copy(det); } catch (e2) { /* ignore */ }
    throw new Error('Wi-Fi filter removed, but the internet cut-off is still on. Details copied.');
  }
  if (!did) throw new Error('That MAC is not in either filter list');
}
async function blockDevice(mac, wireless) {
  // Wi-Fi devices: the Wi-Fi MAC filter only, sent the way the router's own page sends it (it switches the cable filter off, the two are either/or).
  // Wired devices: the cable MAC filter.
  if (wireless) {
    let wOk = false, wOn = false;
    try {
      const w = await loadWBlocked(); if (!(w.st.on && w.st.mode !== '1')) await setWFilter('block');
      if (!(await loadWBlocked()).list.some((x) => x.mac === mac.toLowerCase())) { const r = await wAdd(mac); wOk = r.ok; } else wOk = true;
      await sleep(1200); const w2 = await loadWBlocked(); wOk = w2.list.some((x) => x.mac === mac.toLowerCase()); wOn = w2.st.on;
    } catch (e) { /* reported below */ }
    let pcOk = false; try { pcOk = await pcBind(mac); } catch (e) { /* reported below */ }
    return { ok: wOk || pcOk, on: (wOk && wOn) || pcOk, cable: false, wifi: wOk && wOn, pc: pcOk };
  }
  const st = filterState((await api('GET', MF + 'macfilter.asp')).body);
  if (!(st.on && st.mode === '0')) await postForm(FURL, { 'x.MacFilterPolicy': '0', 'x.MacFilterRight': '1' });
  if (!(await loadBlocked()).some((x) => x.mac === mac.toLowerCase())) await blockMac(mac);
  await sleep(1500);
  const cOk = (await loadBlocked()).some((x) => x.mac === mac.toLowerCase());
  const cOn = filterState((await api('GET', MF + 'macfilter.asp')).body).on;
  return { ok: cOk, on: cOk && cOn, cable: cOk && cOn, wifi: false };
}

/* ---- Internet cut-off by IP (router firewall, page ipincoming). Second method: works even when the Wi-Fi filter is ignored. */
const IPF = '/html/bbsp/ipincoming/';
const IPFR = 'RequestFile=html/bbsp/ipincoming/ipincoming.asp';
async function ipLoad() {
  const r = await api('GET', IPF + 'ipincoming.asp');
  const ob = parseObjs(r.body || '');
  const pf = ob.find((o) => o.type === 'stPortFilter');
  const rules = ob.filter((o) => o.type === 'stFilterIn' && /IpFilterIn\.\d+$/.test(o.f[0] || '')).map((o) => ({ domain: o.f[0], prio: o.f[1], proto: o.f[2], dir: o.f[3], src: o.f[4], src2: o.f[5], action: o.f[8], f: o.f }));
  return { on: !!pf && pf.f[1] === '1', policy: pf ? pf.f[2] : '?', ok: !!pf, rules };
}
async function netOk() {
  try { const c = new AbortController(); const t = setTimeout(() => c.abort(), 6000); await fetch('https://www.gstatic.com/generate_204?' + Date.now(), { mode: 'no-cors', cache: 'no-store', signal: c.signal }); clearTimeout(t); return true; } catch (e) { return false; }
}
const ipFirewall = (on) => postForm('/html/bbsp/ipincoming/set.cgi?x=InternetGatewayDevice.X_HW_Security&' + IPFR, { 'x.IpFilterInRight': on ? '1' : '0' });
const ipRemove = (domain) => postForm(IPF + 'del.cgi?x=InternetGatewayDevice.X_HW_Security.IpFilterIn&' + IPFR, { [domain]: '' });
// Adds one Drop rule for a device's IP (LAN to internet). Turns the firewall on only if needed, checks the phone still has internet, and undoes everything if not.
const ipRuleF = (dir, ip, pr) => ({ 'x.Protocol': 'ALL', 'x.Direction': dir, 'x.Name': '', 'x.Priority': String(pr), 'x.Action': 'Drop', 'x.SourceIPStart': dir === 'Upstream' ? ip : '', 'x.SourceIPEnd': dir === 'Upstream' ? ip : '', 'x.DestIPStart': dir === 'Downstream' ? ip : '', 'x.DestIPEnd': dir === 'Downstream' ? ip : '', 'x.LanSideTcpPort': '', 'x.LanSideUdpPort': '', 'x.WanSideTcpPort': '', 'x.WanSideUdpPort': '' });
const ipMine = (r, ip) => /drop/i.test(r.action) && ((/up/i.test(r.dir) && r.src === ip && r.src2 === ip) || (/down/i.test(r.dir) && r.f[6] === ip && r.f[7] === ip));
async function ipCut(ip, log) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error('No IP address known for that device');
  const st0 = await ipLoad();
  if (!st0.ok) throw new Error('Could not read the router IP filter page, nothing changed');
  if (st0.rules.length >= 31) throw new Error('The router IP filter list is nearly full (32 max)');
  const had = st0.rules.filter((x) => ipMine(x, ip));
  if (had.length >= 2) { log('Rules for ' + ip + ' already exist'); if (!st0.on) await ipFirewall(true); return { ok: true, existed: true }; }
  const base = await netOk(); log('This phone has internet before: ' + (base ? 'yes' : 'no'));
  const added = [];
  for (const dir of ['Upstream', 'Downstream']) {
    if (had.some((x) => (dir === 'Upstream') === /up/i.test(x.dir))) continue;
    const cur = await ipLoad(); const used = cur.rules.filter((x) => (dir === 'Upstream') === /up/i.test(x.dir)).map((x) => +x.prio); let pr = 1; while (used.includes(pr)) pr++;
    log('Adding ' + dir + ' Drop rule for ' + ip + ' (priority ' + pr + ')');
    let slow = false;
    try { await postForm(IPF + 'add.cgi?x=InternetGatewayDevice.X_HW_Security.IpFilterIn&' + IPFR, ipRuleF(dir, ip, pr)); log('Router replied: HTTP ' + (lastWrite ? lastWrite.status + ' ' + lastWrite.reply.slice(0, 160) : '?')); }
    catch (e) { slow = true; log('The router did not answer in 10 s (' + String(e.message).slice(0, 80) + '). It may still be applying the rule. Waiting up to 45 s and checking…'); }
    await sleep(1500);
    let after = null, mine = null;
    for (let t = 0; t < (slow ? 9 : 1); t++) {
      try { after = await ipLoad(); mine = after.rules.find((x) => ipMine(x, ip) && (dir === 'Upstream') === /up/i.test(x.dir) && !cur.rules.some((y) => y.domain === x.domain)); } catch (e) { after = null; }
      if (mine || !slow) break; await sleep(5000);
    }
    if (mine) { added.push(mine); log(dir + ' rule saved: ' + mine.f.join(' | ').slice(0, 160)); } else log(dir + ' rule: the router did not take it. Reply: ' + (lastWrite ? lastWrite.reply : ''));
  }
  if (!added.length && !had.length) return { ok: false };
  let st = await ipLoad();
  if (!st.on) {
    try { await ipFirewall(true); } catch (e) { log('Firewall switch: the router was slow to answer. Checking…'); }
    await sleep(2500);
    for (let t = 0; t < 8; t++) { try { st = await ipLoad(); } catch (e) { /* router busy */ } if (st.on) break; await sleep(4000); }
    log('Firewall now ' + (st.on ? 'on' : 'still off'));
  }
  if (base) {
    const after = await netOk();
    if (!after) {
      log('This phone LOST internet after the change. Undoing…');
      await ipFirewall(st0.on); await sleep(1500);
      for (const r of added) { await ipRemove(r.domain); await sleep(1200); }
      const back = await netOk(); log('Undone. Phone internet: ' + (back ? 'back' : 'not back yet, wait 30 s'));
      return { ok: false, undone: true };
    }
    log('This phone still has internet. Good.');
  }
  return { ok: st.on, rules: added.length + had.length };
}
async function ipUncut(ip) { let n = 0; for (let i = 0; i < 6; i++) { const st = await ipLoad(); const r = st.rules.find((x) => ipMine(x, ip)); if (!r) break; await ipRemove(r.domain); await sleep(1200); n++; } return n; }
const isWireless = (d) => /wireless|wifi|wi-fi|wlan|ssid/i.test([d.portType, d.port].join(' '));

/* ---- DHCP reservations (request names read from the router's own dhcpstatic page) */
const DS = '/html/bbsp/dhcpstatic/';
const DSF = 'RequestFile=html/bbsp/dhcpstatic/dhcpstatic.asp';
async function loadReserved() {
  const r = await api('GET', DS + 'dhcpstatic.asp');
  return parseObjs(r.body).filter((o) => o.type === 'stDhcp' && o.f.some((x) => MAC_RE.test(x))).map((o) => ({
    domain: o.f.find((x) => /^InternetGatewayDevice\./.test(x)) || '',
    ip: o.f.find((x) => IP_RE.test(x)) || '', mac: (o.f.find((x) => MAC_RE.test(x)) || '').toLowerCase(),
  }));
}
const reserveIp = (ip, mac) => postForm(DS + 'add.cgi?x=InternetGatewayDevice.LANDevice.1.LANHostConfigManagement.DHCPStaticAddress&' + DSF, { 'x.Yiaddr': ip, 'x.Chaddr': mac, 'x.Enable': '1' });
const unreserve = (domain) => postForm(DS + 'del.cgi?x=InternetGatewayDevice.LANDevice.1.LANHostConfigManagement.DHCPStaticAddress&' + DSF, { [domain]: '' });

async function restartRouter() {
  sheet('<h2 style="margin:0 0 6px;font-size:22px">Restart the router?</h2><div class="sm" style="margin-bottom:18px">All devices lose internet for about two minutes.</div>' +
    '<button class="b bad full" id="rbgo">Restart now</button><button class="b ghost full" id="x" style="margin-top:8px">Cancel</button>');
  $('#x').onclick = closeSheet;
  $('#rbgo').onclick = async () => {
    closeSheet();
    try {
      const r = await postForm('/html/ssmp/reset/set.cgi?x=InternetGatewayDevice.X_HW_DEBUG.SMP.DM.ResetBoard&RequestFile=html/ssmp/reset/reset.asp', {});
      toast('Sent (HTTP ' + r.status + '). Checking…', 4000);
      await sleep(10000);
      const p = await native('GET', '/', {}, '');
      toast(p.status === 0 ? 'Router is restarting' : 'The router ignored the restart request', 6000);
    } catch (e) { toast(e.message); }
  };
}

/* ------------------------------------------------------------ devices */
let devQuery = '';
views.devices = async function (alive) {
  await sweepTimers().catch(() => {});
  let wfst = null;
  const [list, lanB, wlB, pcB] = await Promise.all([loadDevices(), loadBlocked().catch(() => []), loadWBlocked().then((x) => { wfst = x.st; return x.list; }).catch(() => []), pcList().catch(() => [])]);
  const blocked = lanB.concat(wlB).concat(pcB);
  if (!alive()) return;
  const nicks = getNicks(), timers = jget('timers', {});
  const firstRun = !pref('seen', '');
  const seen = jget('seen', {});
  list.forEach((d) => { if (d.mac && seen[d.mac.toLowerCase()] === undefined) seen[d.mac.toLowerCase()] = firstRun ? 0 : Date.now(); });
  jset('seen', seen);
  const isNew = (d) => d.mac && seen[d.mac.toLowerCase()] && Date.now() - seen[d.mac.toLowerCase()] < 86400000;
  const isBlocked = (m) => m && blocked.some((b) => b.mac === m.toLowerCase());
  const dn = (d) => (d.mac && nicks[d.mac.toLowerCase()]) || d.name || d.devType || d.ip || d.mac || '?';
  list.sort((x, y) => (y.online - x.online) || (ipNum(x.ip) - ipNum(y.ip)));
  const newOnes = list.filter(isNew);
  $('#sub').textContent = list.filter((d) => d.online).length + ' online · ' + list.length + ' known' + (newOnes.length ? ' · ' + newOnes.length + ' new' : '');
  const warn = wfst && !wfst.on && wlB.length ? '<div class="card pad" style="border:1px solid var(--bad)"><b class="err">Wi-Fi filter is OFF</b><div class="sm" style="margin-top:4px">Devices listed as blocked are NOT blocked. Open Blocking and tap Check and fix blocking.</div></div>' : '';
  $('#view').innerHTML = warn + '<input class="pv" id="q" placeholder="Search" autocapitalize="off" value="' + esc(devQuery) + '" style="margin-bottom:14px"><div id="devs"></div>';
  const draw = () => {
    const q = devQuery.trim().toLowerCase();
    const shown = list.filter((d) => !q || [dn(d), d.ip, d.mac].some((x) => (x || '').toLowerCase().includes(q)));
    $('#devs').innerHTML = shown.length ? '<div class="card">' + shown.map((d) =>
      '<div class="row tap" data-i="' + list.indexOf(d) + '"><div class="av' + (d.online ? ' on' : '') + '" style="' + (d.online ? '' : 'opacity:.55') + '">' + PV(((dn(d)).replace(/[^a-z0-9]/gi, '').slice(0, 2) || '?').toUpperCase()) + '</div><div class="grow">' +
      '<div class="name">' + PV(dn(d)) + '</div>' +
      '<div class="sm">' + PV([d.ip, d.mac].filter(Boolean).join(' · ')) + '</div>' +
      (isNew(d) ? '<span class="chip new">New</span>' : '') +
      (isBlocked(d.mac) ? '<span class="chip blocked">Blocked' + (timers[d.mac.toLowerCase()] ? ' · ' + left(timers[d.mac.toLowerCase()]) : '') + '</span>' : '') +
      [d.portType, d.port].filter(Boolean).map((x) => '<span class="chip">' + esc(x) + '</span>').join('') +
      '</div><span class="chev">›</span></div>').join('') + '</div>'
      : '<div class="empty">' + (list.length ? 'No match' : 'No devices found') + '</div>';
    document.querySelectorAll('#devs .row').forEach((row) => { row.onclick = () => deviceSheet(list[+row.dataset.i], isBlocked, dn); });
  };
  $('#q').oninput = (e) => { devQuery = e.target.value; draw(); };
  draw();
  window.__devRefresh = async () => {
    const f = await loadDevices();
    f.sort((x, y) => (y.online - x.online) || (ipNum(x.ip) - ipNum(y.ip)));
    list.splice(0, list.length, ...f);
    $('#sub').textContent = list.filter((d) => d.online).length + ' online · ' + list.length + ' known';
    draw();
  };
};
// While the Devices tab is open and on screen, refresh it every few seconds.
setInterval(() => { if (current === 'devices' && !document.hidden && $('#sheet').hidden && window.__devRefresh && document.activeElement.id !== 'q') window.__devRefresh().catch(() => {}); }, 6000);

function deviceSheet(d, isBlocked, dn) {
  const blocked = isBlocked(d.mac);
  let dur = 0;
  sheet('<h2 style="margin:0 0 4px;font-size:24px;letter-spacing:-.02em">' + PV(dn(d)) + '</h2>' +
    '<div class="sm">' + PV([d.ip, d.mac].filter(Boolean).join(' · ')) + '</div>' +
    '<div style="margin:10px 0 4px">' + [d.status, d.portType, d.port, d.ipType, d.devType, d.time].concat(d.other).filter(Boolean).map((x) => '<span class="chip pv">' + esc(x) + '</span>').join('') + '</div>' +
    (d.mac ? '<label>Nickname (kept on this phone)</label><div class="seg" style="flex-wrap:nowrap"><input class="pv" id="nick" value="' + esc(getNicks()[d.mac.toLowerCase()] || '') + '" placeholder="e.g. Ali\'s iPhone"><button class="b soft" id="nsave">Save</button></div>' : '') +
    (d.mac && !blocked ? '<label>Block for</label><div class="segc" id="dur"><button data-h="0" class="on">Forever</button><button data-h="1">1 h</button><button data-h="2">2 h</button><button data-h="8">8 h</button><button data-h="24">24 h</button></div>' : '') +
    '<div style="height:18px"></div>' +
    (d.mac ? (blocked
      ? '<button class="b soft full" id="act">Unblock this device</button><div style="margin-top:8px"><button class="b bad full" id="kickb">Kick off now (restarts Wi-Fi, everyone drops ~15 s)</button></div><div class="sm" id="kickmsg" style="margin-top:8px"></div>'
      : '<button class="b bad full" id="act">Block this device</button><div class="sm" style="margin-top:8px">Blocking stops it joining and cuts its internet at the router firewall. If it still stays connected, Kick off now restarts Wi-Fi.</div>') : '') +
    '<button class="b ghost full" id="x" style="margin-top:6px">Close</button>');
  $('#x').onclick = closeSheet;
  document.querySelectorAll('#dur button').forEach((b) => b.onclick = () => {
    dur = +b.dataset.h; document.querySelectorAll('#dur button').forEach((x) => x.classList.toggle('on', x === b));
    if (dur) $('#act').textContent = 'Block for ' + dur + ' h'; else $('#act').textContent = 'Block this device';
  });
  const ns = $('#nsave');
  if (ns) ns.onclick = () => {
    const n = getNicks(); const v = $('#nick').value.trim();
    if (v) n[d.mac.toLowerCase()] = v; else delete n[d.mac.toLowerCase()];
    jset('nicks', n); closeSheet(); toast('Saved'); go('devices');
  };
  const kb = $('#kickb');
  if (kb) kb.onclick = async () => {
    if (kb.dataset.c !== '1') { kb.dataset.c = '1'; kb.textContent = 'Tap again. Calls on Wi-Fi will drop'; setTimeout(() => { kb.dataset.c = ''; kb.textContent = 'Kick off now (restarts Wi-Fi, everyone drops ~15 s)'; }, 5000); return; }
    kb.disabled = true; kb.textContent = 'Restarting Wi-Fi…';
    let k; try { k = await kickWifi(d.mac); } catch (e) { k = { err: e.message }; }
    const m = $('#kickmsg'); if (m) m.textContent = k.err ? k.err : !k.was ? 'It was not on Wi-Fi.' : k.gone === true ? 'Kicked off. It is gone from the router\'s connected list.' : k.gone === false ? 'Wi-Fi restarted but the router still shows it connected.' : 'Wi-Fi restarted. Could not re-check yet.';
    kb.disabled = false; kb.dataset.c = ''; kb.textContent = 'Kick off now (restarts Wi-Fi, everyone drops ~15 s)';
  };
  const act = $('#act');
  if (act) act.onclick = async () => {
    if (act.dataset.c !== '1') { act.dataset.c = '1'; act.textContent = 'Tap again to confirm'; return; }
    act.disabled = true;
    try {
      const key = d.mac.toLowerCase();
      if (blocked) {
        await unblockAny(d.mac);
        const t = jget('timers', {}); delete t[key]; jset('timers', t);
        closeSheet(); toast('Unblocked'); go('devices');
      } else {
        const r = await blockDevice(d.mac, isWireless(d));
        if (r.ok && dur) { const t = jget('timers', {}); t[key] = Date.now() + dur * 3600000; jset('timers', t); }
        const cut = null;
        closeSheet();
        toast(!(r.ok && r.on) ? (r.ok ? 'Added, but the filter is still off' : 'The router did not accept it') : r.pc ? 'Blocked. Its internet is cut now. It may still show as connected to Wi-Fi.' : 'Blocked in the Wi-Fi filter only. Internet cut-off (parental control) was not accepted, so a connected device stays online.', 7000);
        go('devices');
      }
    } catch (e) { toast(e.message); act.disabled = false; }
  };
}

async function writeWifi(name, pw, enc, extra) {
  enc = enc || 'TKIPandAESEncryption'; // what the router had originally
  return postForm('/html/amp/wlanbasic/set.cgi?w=InternetGatewayDevice.X_HW_DEBUG.AMP.WifiCoverSetWlanBasic' +
        '&y=InternetGatewayDevice.LANDevice.1.WLANConfiguration.1' +
        '&z=InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.WPS' +
        '&k=InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.PreSharedKey.1' +
        '&RequestFile=html/amp/wlanbasic/WlanBasic.asp', Object.assign({
        'y.Enable': '1', 'y.SSIDAdvertisementEnabled': '1', 'y.SSID': name, 'y.X_HW_AssociateNum': '32',
        'y.BeaconType': 'WPAand11i', 'y.X_HW_WPAand11iAuthenticationMode': 'PSKAuthentication',
        'y.X_HW_WPAand11iEncryptionModes': enc, 'k.PreSharedKey': pw,
        'y.X_HW_GroupRekey': '3600', 'z.Enable': '0', 'z.X_HW_ConfigMethod': 'PushButton',
        'w.SsidInst': '1', 'w.SSID': name, 'w.Enable': '1', 'w.Standard': '11bgn',
        'w.BasicAuthenticationMode': 'None', 'w.BasicEncryptionModes': 'TKIPandAESEncryption',
        'w.WPAAuthenticationMode': 'EAPAuthentication', 'w.WPAEncryptionModes': 'TKIPandAESEncryption',
        'w.IEEE11iAuthenticationMode': 'EAPAuthentication', 'w.IEEE11iEncryptionModes': enc,
        'w.MixAuthenticationMode': 'PSKAuthentication', 'w.MixEncryptionModes': enc,
        'w.BeaconType': 'WPAand11i', 'w.WEPEncryptionLevel': '104-bit', 'w.WEPKeyIndex': '1', 'w.Key': pw,
  }, extra || {}));
}

/* ---- Wi-Fi Cover service: weak-signal switching (kicks clients under about -79 dBm) ---- */
async function coverRead() {
  const r = await api('GET', '/html/amp/wificovercfg/wifiCover.asp', BRH); const b = r.body || '';
  const fm = /function\s+stWifiCoverService\s*\(([^)]*)\)/.exec(b); const names = fm ? fm[1].split(',').map((x) => x.trim()) : [];
  const ob = parseObjs(b).find((o) => o.type === 'stWifiCoverService'); const rec = {};
  if (ob) { rec.domain = ob.f[0]; names.slice(1).forEach((n, i) => { rec[n] = ob.f[i + 1]; }); }
  return { ok: !!ob && /AutoSwitchAP/i.test(Object.keys(rec).join(' ')), rec, names, domain: ob ? ob.f[0] : '' };
}
const coverSet = (domain, on) => postForm('/html/amp/wificovercfg/set.cgi?x=' + domain + '&RequestFile=html/amp/wificovercfg/wifiCover.asp', { 'x.AutoSwitchAP': on ? '1' : '0' });

async function chanRead() {
  const r = await api('GET', '/html/amp/wlanbasic/WlanBasic.asp', BRH); const o = parseObjs(r.body || '');
  const cfg = o.find((x) => x.type === 'stWlanWifi' && /WLANConfiguration\.1$/.test(x.f[0] || '') && x.f.length > 9);
  const info = o.find((x) => x.type === 'stWlan' && /WLANConfiguration\.1$/.test(x.f[0] || '') && x.f[2] === 'ath0' && x.f.length < 20);
  const nm = o.find((x) => x.type === 'stWlan' && /WLANConfiguration\.1$/.test(x.f[0] || '') && x.f[3]); const k = o.find((x) => x.type === 'stPreSharedKey' && /WLANConfiguration\.1\./.test(x.f[0] || ''));
  return { cfg: cfg ? cfg.f : null, std: cfg ? cfg.f[4] : '?', power: cfg ? cfg.f[6] : '?', setting: cfg ? (cfg.f[8] === '1' ? 'Auto' : cfg.f[5]) : '?', inUse: info ? info.f[13] : '?', width: cfg ? (cfg.f[9] === '1' ? '20 MHz only' : 'auto 20/40 MHz') : '?', name: nm ? (nm.f[2] === 'ath0' ? nm.f[3] : nm.f[3]) : '', pw: k ? k.f[1] : '' };
}
const encSeen = (body) => { const l = (body || '').split(/\r?\n/).find((x) => /new stWlan\("InternetGatewayDevice\.LANDevice\.1\.WLANConfiguration\.1"/.test(x)) || ''; const m = l.match(/"(WPAand11i|11i|WPA|Basic|None)","[^"]*","[^"]*","([^"]*)","[^"]*","([^"]*)","[^"]*","([^"]*)"/); if (!m) return 'unknown'; const nice = (t) => ({ TKIPandAESEncryption: 'TKIP + AES', AESEncryption: 'AES only', TKIPEncryption: 'TKIP only' }[t] || t); const use = m[1] === 'WPAand11i' ? m[4] : m[1] === '11i' ? m[3] : m[1] === 'WPA' ? m[2] : ''; return (m[1] === 'WPAand11i' ? 'WPA + WPA2: ' : m[1]) + nice(use); };
/* ------------------------------------------------------------ wi-fi */
views.wifi = async function (alive) {
  const l = await api('GET', '/html/amp/common/wlan_list.asp');
  if (!alive()) return;
  const nets = parseObjs(l.body).filter((o) => o.type === 'stWlanInfo').map((o) => {
    const m = /WLANConfiguration\.(\d+)$/.exec(o.f[0] || '');
    return { idx: m ? +m[1] : 0, ssid: o.f[2] || '', f: o.f };
  }).filter((n) => n.idx);
  const main = nets.find((n) => n.idx === 1);
  const ssid = main ? main.ssid : pref('ssid', '');
  $('#sub').textContent = nets.length + ' network' + (nets.length === 1 ? '' : 's');
  $('#view').innerHTML =
    '<div class="card pad"><h2>2.4 GHz network</h2>' +
    '<label>Network name</label><input class="pv" id="ssid" value="' + esc(ssid) + '" autocapitalize="off">' +
    '<label>New password (8–63 characters)</label><input class="pv" id="pw" autocapitalize="off" autocomplete="off" placeholder="Type the new password">' +
    '<div style="margin-top:18px"><button class="b full" id="go">Save changes</button></div>' +
    '<div class="sm" style="margin-top:12px">Everything on Wi-Fi, including this phone, drops and has to rejoin.</div></div>' +
    '<div class="sec">Share</div><div class="card pad"><button class="b soft full" id="qrb">Show QR code to join this Wi-Fi</button>' +
    '<div class="sm" style="margin:10px 0 0">Anyone scans it with their phone camera and joins without typing the password.</div></div>' +
    '<div class="sec">Connection speed</div><div class="card pad"><div class="kv" style="border-top:0"><span>Encryption now</span><span id="encnow">Reading…</span></div><div class="sm" style="margin:8px 0 12px">Original router setting: TKIP + AES. Either button keeps your name and password, and Wi-Fi drops for a moment.</div><button class="b soft full" id="encfix">Set encryption to AES only</button><div style="margin-top:8px"><button class="b soft full" id="encback">Set back to TKIP + AES (the original)</button></div></div>' +
    '<div class="sec">Wi-Fi channel</div><div class="card pad"><div class="kv" style="border-top:0"><span>Channel setting</span><span id="chset">Reading…</span></div><div class="kv"><span>Channel in use</span><span id="chuse">…</span></div><div class="kv"><span>Mode · width · power</span><span id="chmode">…</span></div><div class="sm" style="margin:8px 0 12px">Pins channel 11, the one furthest from the neighbour network now on channel 1. Keeps 20 MHz, full power and the same mode. Wi-Fi drops for a moment. Undo puts the channel back to Auto.</div><button class="b full" id="chbest">Apply best settings</button><div style="margin-top:8px"><button class="b soft full" id="chundo">Undo (channel back to Auto)</button></div><div class="sm" style="margin:12px 0 8px">Or pick a channel only:</div><div style="display:flex;gap:8px"><button class="b soft full" data-ch="1">1</button><button class="b soft full" data-ch="6">6</button><button class="b soft full" data-ch="11">11</button><button class="b soft full" data-ch="0">Auto</button></div><div class="sm" id="chmsg" style="margin-top:10px"></div></div>' +
    '<div class="sec">Signal now</div><div class="card pad"><div class="sm" style="margin:0 0 10px">How loudly the router hears each phone, and each neighbour network and the channel it is on. Closer to zero is louder: -40 is right next to the router, -65 good, -80 weak.</div><button class="b full" id="sigb">Read signal now</button><div id="sigout" style="margin-top:12px"></div></div>' +
    '<div class="sec">Wi-Fi mode</div><div class="card pad"><div class="sm" style="margin:0 0 12px">The router now allows the oldest, slowest Wi-Fi types (b and g) as well as n. Mode 11n only turns those off, so every phone talks the fast way. Very old devices that only know b/g will not be able to join. Wi-Fi drops for a moment. The result below is read back from the router.</div><button class="b full" id="mn">Set mode to 11n only</button><div style="margin-top:8px"><button class="b soft full" id="mundo">Undo (back to 11bgn, the original)</button></div></div>' +
    '<div class="sec">Weak signal</div><div class="card pad"><div class="kv" style="border-top:0"><span>Weak-signal switching</span><span id="covnow">Reading…</span></div><div class="sm" style="margin:8px 0 12px">A router setting (Wi-Fi Cover) that drops phones whose signal is weaker than about -79. In a far room that can cut the connection. Turn it off, then test the far room.</div><button class="b soft full" id="covoff">Turn off weak-signal switching</button><div style="margin-top:8px"><button class="b soft full" id="covon">Turn it back on</button></div></div>' +
    '<div class="sec">All networks on the router</div><div class="card">' +
    (nets.length ? nets.map((n) => '<div class="row"><div class="grow"><div class="name">' + PV(n.ssid || '(no name)') + '</div><div class="sm">' + (n.idx <= 4 ? '2.4 GHz' : '5 GHz') + ' · network ' + n.idx + '</div></div></div>').join('') : '<div class="empty">None found</div>') + '</div>' +
    '<div class="sm" style="margin:0 8px 14px">Only the 2.4 GHz network can be edited here for now. 5 GHz and guest need one recording from the old portal (More → Record).</div>';

  $('#qrb').onclick = async () => {
    try {
      const r = await api('GET', '/html/amp/wlanbasic/WlanBasic.asp', BRH);
      const o = parseObjs(r.body); const w = o.find((x) => x.type === 'stWlan' && /WLANConfiguration\.1$/.test(x.f[0] || '')); const k = o.find((x) => x.type === 'stPreSharedKey' && /WLANConfiguration\.1\./.test(x.f[0] || ''));
      const nm = w ? w.f[3] : ssid, pw = k ? k.f[1] : '';
      if (!nm || !pw) throw new Error('Could not read the Wi-Fi password from the router');
      const q = (x) => x.replace(/([\\;,:"])/g, '\\$1');
      sheet('<h2 style="margin:0 0 12px;font-size:24px;letter-spacing:-.02em;text-align:center">Join ' + PV(nm) + '</h2><div class="pv" style="display:flex;justify-content:center">' + QR.svg('WIFI:T:WPA;S:' + q(nm) + ';P:' + q(pw) + ';;', 260) + '</div>' +
        '<div class="kv" style="margin-top:14px"><span>Password</span><span class="pv">' + esc(pw) + '</span></div>' +
        '<div class="sm" style="margin:8px 0 14px;text-align:center">Open the camera on the other phone and point it here.</div><button class="b ghost full" id="x">Close</button>');
      $('#x').onclick = closeSheet;
    } catch (e) { toast(e.message, 4000); }
  };
  const readEnc = async () => { try { const r = await api('GET', '/html/amp/wlanbasic/WlanBasic.asp', BRH); $('#encnow').textContent = encSeen(r.body); } catch (e) { $('#encnow').textContent = 'could not read'; } };
  readEnc();
  const encSet = (id, enc, label) => { $(id).onclick = async () => {
    const b = $(id);
    if (b.dataset.c !== '1') { b.dataset.c = '1'; b.textContent = 'Tap again to confirm'; return; }
    b.disabled = true;
    try {
      const r = await api('GET', '/html/amp/wlanbasic/WlanBasic.asp', BRH); const o = parseObjs(r.body);
      const w = o.find((x) => x.type === 'stWlan' && /WLANConfiguration\.1$/.test(x.f[0] || '')); const k = o.find((x) => x.type === 'stPreSharedKey' && /WLANConfiguration\.1\./.test(x.f[0] || ''));
      if (!w || !w.f[3] || !k || !k.f[1]) throw new Error('Could not read the current name and password, nothing changed');
      await writeWifi(w.f[3], k.f[1], enc); await sleep(2500); await readEnc();
      toast('Sent. Check "Encryption now", then reconnect your devices.', 5000);
    } catch (e) { toast(e.message, 5000); }
    b.disabled = false; b.dataset.c = ''; b.textContent = label;
  }; };
  encSet('#encfix', 'AESEncryption', 'Set encryption to AES only');
  encSet('#encback', 'TKIPandAESEncryption', 'Set back to TKIP + AES (the original)');
  const chShow = async () => { try { const c = await chanRead(); $('#chset').textContent = c.setting; $('#chuse').textContent = c.inUse; $('#chmode').textContent = c.std + ' · ' + c.width + ' · power ' + c.power + '%'; return c; } catch (e) { $('#chset').textContent = 'could not read'; return null; } };
  chShow();
  document.querySelectorAll('button[data-ch]').forEach((b) => b.onclick = async () => {
    const ch = b.dataset.ch, label = b.textContent;
    if (b.dataset.c !== '1') { b.dataset.c = '1'; b.textContent = 'Sure?'; setTimeout(() => { b.dataset.c = ''; b.textContent = label; }, 4000); return; }
    b.dataset.c = ''; b.textContent = 'Working…';
    try {
      const c = await chanRead(); if (!c.name || !c.pw) throw new Error('Could not read the current name and password, nothing changed');
      await writeWifi(c.name, c.pw, undefined, ch === '0' ? { 'y.AutoChannelEnable': '1', 'y.Channel': '0' } : { 'y.AutoChannelEnable': '0', 'y.Channel': ch });
      await sleep(6000); let d = null; try { d = await chShow(); } catch (e) { /* ignore */ }
      const ok = d && (ch === '0' ? d.setting === 'Auto' : d.setting === ch);
      $('#chmsg').textContent = ok ? 'Router is now on ' + (ch === '0' ? 'Auto' : 'channel ' + ch) + '. Reconnect and test.' : 'The router did not take it (setting reads ' + (d ? d.setting : '?') + '). Nothing else changed.';
    } catch (e) { $('#chmsg').textContent = e.message; }
    b.textContent = label;
  });
  const bestSet = (id, extra, label, expect) => { $(id).onclick = async () => {
    const b = $(id);
    if (b.dataset.c !== '1') { b.dataset.c = '1'; b.textContent = 'Tap again to confirm'; setTimeout(() => { b.dataset.c = ''; b.textContent = label; }, 4000); return; }
    b.dataset.c = ''; b.textContent = 'Working…';
    try {
      const c = await chanRead(); if (!c.name || !c.pw) throw new Error('Could not read the current name and password, nothing changed');
      await writeWifi(c.name, c.pw, undefined, extra);
      await sleep(6000); const d = await chShow(); const got = d ? { ch: d.setting, std: d.std, w: d.width } : {};
      const ok = d && Object.keys(expect).every((k) => got[k] === expect[k]);
      $('#chmsg').textContent = ok ? 'Done: ' + d.setting + ' · ' + d.std + ' · ' + d.width + '. Reconnect and test your mom\'s room.' : 'The router did not take all of it. It now reads: channel ' + (d ? d.setting : '?') + ', ' + (d ? d.std : '?') + ', ' + (d ? d.width : '?') + '.';
    } catch (e) { $('#chmsg').textContent = e.message; }
    b.textContent = label;
  }; };
  bestSet('#chbest', { 'y.AutoChannelEnable': '0', 'y.Channel': '11', 'y.X_HW_HT20': '1', 'y.TransmitPower': '100' }, 'Apply best settings', { ch: '11', w: '20 MHz' });
  bestSet('#mn', { 'y.X_HW_Standard': '11n', 'w.Standard': '11n' }, 'Set mode to 11n only', { std: '11n' });
  bestSet('#mundo', { 'y.X_HW_Standard': '11bgn', 'w.Standard': '11bgn' }, 'Undo (back to 11bgn, the original)', { std: '11bgn' });
  bestSet('#chundo', { 'y.AutoChannelEnable': '1', 'y.Channel': '0' }, 'Undo (channel back to Auto)', { ch: 'Auto' });
  $('#sigb').onclick = async () => {
    const b = $('#sigb'), out = $('#sigout'); b.disabled = true; b.textContent = 'Reading…';
    try {
      const nm = {}; try { (await loadDevices()).forEach((d) => { if (d.mac) nm[d.mac.toLowerCase()] = d.name || ''; }); } catch (e) { /* optional */ }
      const a = await api('POST', '/html/amp/wlaninfo/getassociateddeviceinfo.asp', Object.assign({}, BRH, FORM), '');
      const devs = parseObjs(a.body || '').filter((o) => o.type === 'stAssociatedDevice' && /^[0-9a-f:]{17}$/i.test(o.f[1] || '')).map((o) => ({ n: nm[o.f[1].toLowerCase()] || o.f[1], r: parseInt(o.f[5], 10), noise: o.f[6], snr: o.f[7], q: o.f[8] })).sort((x, y) => y.r - x.r);
      const c = await chanRead();
      const nb = await api('POST', '/html/amp/wlaninfo/getneighbourAPinfo.asp', Object.assign({}, BRH, FORM), '');
      const nbs = parseObjs(nb.body || '').filter((o) => o.type === 'stNeighbourAP').map((o) => ({ n: o.f[1] || '(hidden)', ch: o.f[4], r: parseInt(o.f[5], 10) })).sort((x, y) => y.r - x.r);
      const row = (l, r) => '<div class="kv"><span>' + esc(l) + '</span><span>' + r + '</span></div>';
      let raw = ''; try { const wb = await api('GET', '/html/amp/wlanbasic/WlanBasic.asp', BRH); raw = parseObjs(wb.body || '').filter((o) => /^stWlan/.test(o.type) && /WLANConfiguration\.1(\.|$)/.test(o.f[0] || '')).map((o) => o.type + ' ' + o.f.map((v, i) => i + '=' + (/key|pass|psk/i.test(o.type) ? '***' : v)).join(' | ')).join('\n'); } catch (e) { /* optional */ }
      const known = c.inUse && c.inUse !== '?' && /^\d+$/.test(c.inUse);
      if (!known) { try { ONT.copy('UI ' + UI_VER + ' channel fields\n' + raw); } catch (e) { /* ignore */ } }
      out.innerHTML = '<div class="sm" style="margin:0 0 4px">' + (known ? 'Router is on channel ' + esc(c.inUse) : 'Router channel in use: could not read (setting is ' + esc(c.setting) + '; field list copied for me)') + '. Phones connected (what the router hears):</div>' +
        (devs.length ? devs.map((d) => row(d.n, (isNaN(d.r) ? '?' : d.r + ' dBm') + ' · noise ' + esc(d.noise) + ' · SNR ' + esc(d.snr) + ' · quality ' + esc(d.q))).join('') : '<div class="sm">None connected</div>') +
        '<div class="sm" style="margin:12px 0 4px">Other networks nearby (channel, strength):</div>' +
        (nbs.length ? nbs.map((d) => row(d.n, 'ch ' + esc(d.ch) + ' · ' + (isNaN(d.r) ? '?' : d.r + ' dBm'))).join('') : '<div class="sm">None heard</div>');
    } catch (e) { out.textContent = e.message; }
    b.disabled = false; b.textContent = 'Read signal now';
  };
  const covShow = async () => { try { const c = await coverRead(); $('#covnow').textContent = c.ok ? Object.keys(c.rec).filter((k) => k !== 'domain').map((k) => k.replace(/^x\./, '') + ' ' + c.rec[k]).join(' · ').slice(0, 160) : 'could not read'; return c; } catch (e) { $('#covnow').textContent = 'could not read'; return null; } };
  covShow();
  const covBtn = (id, on, label) => { $(id).onclick = async () => {
    const b = $(id); if (b.dataset.c !== '1') { b.dataset.c = '1'; b.textContent = 'Tap again to confirm'; return; }
    b.disabled = true;
    try {
      const c = await coverRead(); if (!c.ok || !c.domain) throw new Error('Could not read the Wi-Fi Cover settings, nothing changed');
      await coverSet(c.domain, on); await sleep(2000); const d = await covShow();
      const key = d && Object.keys(d.rec).find((k) => /AutoSwitchAP/i.test(k)); const v = key ? d.rec[key] : '?';
      toast(String(v) === (on ? '1' : '0') ? 'Done. Test the far room.' : 'The router did not change it (reads ' + v + ')', 6000);
    } catch (e) { toast(e.message, 6000); }
    b.disabled = false; b.dataset.c = ''; b.textContent = label;
  }; };
  covBtn('#covoff', false, 'Turn off weak-signal switching'); covBtn('#covon', true, 'Turn it back on');
  $('#go').onclick = async () => {
    const pw = $('#pw').value, name = $('#ssid').value.trim();
    if (pw.length < 8 || pw.length > 63) return toast('Password must be 8–63 characters');
    if (!name) return toast('Network name is empty');
    const b = $('#go');
    if (b.dataset.c !== '1') { b.dataset.c = '1'; b.textContent = 'Tap again to confirm'; return; }
    b.disabled = true;
    try {
      const r = await writeWifi(name, pw);
      toast(r.status < 400 ? 'Sent. Rejoin Wi-Fi with the new password.' : 'Router said HTTP ' + r.status, 5000);
    } catch (e) { toast(e.message); }
    b.disabled = false; b.dataset.c = ''; b.textContent = 'Save changes';
  };
};

/* ------------------------------------------------------------ blocking */

views.block = async function (alive) {
  await sweepTimers().catch(() => {});
  const [lan, wl, on, pcl] = await Promise.all([loadBlocked().catch(() => []), loadWBlocked(), assocMacs().catch(() => []), pcList().catch(() => [])]);
  if (!alive()) return;
  const nicks = getNicks(), timers = jget('timers', {});
  let names = {}; try { (await loadDevices()).forEach((d) => { if (d.mac) names[d.mac.toLowerCase()] = d.name || d.devType || ''; }); } catch (e) { /* optional */ }
  const macs = Array.from(new Set(wl.list.map((x) => x.mac).concat(lan.map((x) => x.mac)).concat(pcl.map((x) => x.mac))));
  $('#sub').textContent = macs.length + ' blocked';
  const row = (m) => '<div class="row"><div class="grow"><div class="name">' + PV(nicks[m] || names[m] || 'Unknown device') + '</div><div class="sm">' + PV(m) + (timers[m] ? ' · ' + left(timers[m]) : '') + '</div></div>' +
    (on.includes(m) ? '<span class="chip" style="margin-right:8px">On Wi-Fi</span>' : '') + '<button class="b soft sm2" data-u="' + m + '">Unblock</button></div>';
  $('#view').innerHTML =
    '<div class="card pad"><div class="sm">To block a device, open the Devices tab, tap it and tap Block. Blocked devices are listed here.</div></div>' +
    '<div class="sec">Blocked</div><div class="card">' + (macs.length ? macs.map(row).join('') : '<div class="empty">Nothing blocked</div>') + '</div>' +
    (macs.length ? '<div class="card pad"><button class="b full" id="reapply">Re-apply blocking to all blocked devices</button><div class="sm" style="margin-top:8px">Puts every blocked device back in both router filters and turns them on.</div><div id="rao" style="margin-top:10px" hidden></div></div>' : '') +
    '<div class="card pad"><h2>Add by MAC address</h2><input class="pv" id="mac" placeholder="aa:bb:cc:dd:ee:ff" autocapitalize="off"><div style="margin-top:12px"><button class="b full" id="add">Block</button></div></div>';
  $('#add').onclick = async () => {
    const mac = $('#mac').value.trim();
    if (!MAC_RE.test(mac)) return toast('That is not a valid MAC address');
    const b = $('#add'); b.disabled = true; b.textContent = 'Working…';
    try { const r = await blockDevice(mac, true); toast(r.ok && r.on ? (r.pc ? 'Blocked. Internet cut now.' : 'Blocked in the Wi-Fi filter only; internet cut-off not accepted.') : r.ok ? 'Added, but the filter is off' : 'The router did not accept it', 5000); go('block'); } catch (e) { toast(e.message); b.disabled = false; b.textContent = 'Block'; }
  };
  const ra = $('#reapply');
  if (ra) ra.onclick = async () => {
    ra.disabled = true; const o = $('#rao'); o.hidden = false; const out = [];
    for (const m of macs) { try { const r = await blockDevice(m, true); out.push((r.ok && r.on ? 'OK ' : 'FAILED ') + m + (r.cable ? ' · cable filter on' : '') + (r.wifi ? ' · Wi-Fi filter on' : '')); } catch (e) { out.push('ERROR ' + m + ' ' + e.message); } o.textContent = out.join('\n'); }
    toast('Done', 3000);
  };
  document.querySelectorAll('button[data-u]').forEach((b) => b.onclick = async () => {
    if (b.dataset.c !== '1') { b.dataset.c = '1'; b.textContent = 'Sure?'; return; }
    try { await unblockAny(b.dataset.u); const t = jget('timers', {}); delete t[b.dataset.u]; jset('timers', t); toast('Unblocked'); go('block'); } catch (e) { toast(e.message); }
  });
};

views.blocktools = async function (alive) {
  await sweepTimers().catch(() => {});
  const [lan, wl, lanPage] = await Promise.all([loadBlocked().catch(() => []), loadWBlocked(), api('GET', MF + 'macfilter.asp')]);
  if (!alive()) return;
  const timers = jget('timers', {}), nicks = getNicks();
  const lst = filterState(lanPage.body), wst = wl.st;
  const modeOf = (st) => !st.on ? 'off' : st.mode === '1' ? 'allow' : 'block';
  $('#sub').textContent = (wl.list.length + lan.length) + ' blocked';
  const sw = (id, m) => '<div class="segc" id="' + id + '"><button data-m="off" class="' + (m === 'off' ? 'on' : '') + '">Off</button><button data-m="block" class="' + (m === 'block' ? 'on' : '') + '">Blocklist</button><button data-m="allow" class="' + (m === 'allow' ? 'on' : '') + '">Allowlist</button></div>';
  const rows = (list, kind) => list.length ? list.map((x, i) => '<div class="row"><div class="grow"><div class="name">' + PV(nicks[x.mac] || x.mac) + '</div><div class="sm">' + PV(x.mac) + (timers[x.mac] ? ' · ' + left(timers[x.mac]) : '') + '</div></div><button class="b soft sm2" data-k="' + kind + '" data-u="' + i + '">Remove</button></div>').join('') : '<div class="empty">Nothing blocked</div>';
  $('#view').innerHTML =
    '<div class="card pad"><h2>Check blocking</h2><div class="sm">Checks that the filter is really on, switches it on if it isn\'t, and shows whether any blocked device is still on Wi-Fi.</div><div style="margin-top:12px"><button class="b full" id="chk2">Check and fix blocking</button></div><div style="margin-top:8px"><button class="b soft full" id="force">Force block (tries every fix)</button></div><div id="chkout" style="margin-top:12px" hidden></div></div>' +
    '<div class="card pad"><h2>Try one method at a time</h2><div class="sm">Pick a device that is NOT the phone you are holding, apply one method, then test internet on that other phone. The result lists what the router now holds. If something fails, the full detail is copied for you.</div><select class="pv" id="mdev" style="width:100%;margin-top:10px"></select>' +
    '<div style="margin-top:10px"><button class="b full" id="ma">A: Wi-Fi filter only</button></div><div style="margin-top:8px"><button class="b full" id="md">Internet cut-off (parental control)</button></div><div style="margin-top:8px"><button class="b soft full" id="mu">Undo everything for this device</button></div><div class="sm" id="mout" style="margin-top:12px;white-space:pre-wrap"></div></div>' +
    '<div class="card pad"><h2>Cut internet by IP</h2><div class="sm">Second method. Uses the router firewall, so it works even when the Wi-Fi filter is ignored. The device stays connected but gets no internet. If your own phone loses internet because of it, the app undoes it by itself.</div><div style="margin-top:12px"><button class="b full" id="ipcut">Cut internet for blocked devices</button></div><div id="ipout" style="margin-top:12px" hidden></div><div id="iprules"></div></div>' +
    '<div class="card pad"><h2>Wi-Fi filter</h2>' + sw('wsw', modeOf(wst)) +
    '<div class="sm" style="margin-top:12px">This is the one that blocks phones and laptops on Wi-Fi. Blocklist: listed devices are cut off. Allowlist: only listed devices get in, so be careful.</div></div>' +
    '<div class="sec">Blocked on Wi-Fi</div><div class="card">' + rows(wl.list, 'w') + '</div>' +
    '<div class="card pad"><h2>Add by MAC address</h2><input class="pv" id="mac" placeholder="aa:bb:cc:dd:ee:ff" autocapitalize="off"><div style="margin-top:12px"><button class="b full" id="add">Block on Wi-Fi</button></div></div>' +
    '<div class="sec">Wired devices (cable)</div><div class="card pad"><h2>Cable filter</h2>' + sw('lsw', modeOf(lst)) + '<div class="sm" style="margin-top:12px">Only affects devices plugged into the router by cable.</div></div>' +
    '<div class="card">' + rows(lan, 'l') + '</div>';
  const swHandler = (id, wifi) => document.querySelectorAll('#' + id + ' button').forEach((b) => b.onclick = async () => {
    const m = b.dataset.m;
    if (m === 'allow' && b.dataset.c !== '1') { b.dataset.c = '1'; toast('Allowlist cuts off everyone not listed. Tap again to confirm.', 4500); return; }
    try {
      let after;
      if (wifi) after = await setWFilter(m);
      else { await postForm(FURL, { 'x.MacFilterPolicy': m === 'allow' ? '1' : '0', 'x.MacFilterRight': m === 'off' ? '0' : '1' }); await sleep(1500); after = filterState((await api('GET', MF + 'macfilter.asp')).body); }
      toast(modeOf(after) === m ? 'Filter: ' + ({ off: 'off', block: 'blocklist', allow: 'allowlist' })[m] : 'The router did not change the filter', 4500);
      go(current === 'blocktools' ? 'blocktools' : 'block');
    } catch (e) { toast(e.message); }
  });
  $('#chk2').onclick = async () => {
    const b = $('#chk2'), o = $('#chkout'); b.disabled = true; o.hidden = false; const lines = []; let plain = '';
    const say = (t, cls, raw) => { lines.push('<div class="' + (cls || '') + '" style="margin:5px 0">' + t + '</div>'); plain += (raw || t.replace(/<[^>]+>/g, '')) + '\n'; o.innerHTML = lines.join(''); };
    try {
      say('Checking…');
      let w = await loadWBlocked();
      if (!w.st.on || w.st.mode === '1') {
        say('The Wi-Fi filter was ' + stateText(w.st) + ', so nobody was being blocked. Switching it to blocklist…', 'err');
        const st = await setWFilter('block'); say('Filter is now ' + stateText(st), st.on ? 'okc' : 'err'); w = await loadWBlocked();
      } else say('Filter is ' + stateText(w.st), 'okc');
      say(w.list.length + ' device(s) in the blocklist');
      w.list.forEach((x) => say('<span class="sm">' + PV(x.mac) + ' · ' + esc(x.f.filter((v) => v && v !== x.mac && !/^InternetGatewayDevice/.test(v)).join(' · ')) + '</span>', '', 'entry ' + x.mac + ' ' + x.f.join(' | ')));
      const on = await assocMacs(); const leaks = w.list.filter((x) => on.includes(x.mac));
      say('On Wi-Fi right now: ' + on.length + ' device(s)');
      try {
        const devs = await loadDevices(); const nk = getNicks();
        const rowsHtml = on.map((m, i) => { const d = devs.find((x) => x.mac && x.mac.toLowerCase() === m); const blocked = w.list.some((x) => x.mac === m); return '<div class="row" style="padding:8px 0"><div class="grow"><div class="name">' + PV((d && (nk[m] || d.name || d.devType)) || 'Unknown device') + '</div><div class="sm">' + PV(m + (d && d.ip ? ' · ' + d.ip : '')) + '</div></div>' + (blocked ? '<span class="chip blocked">Blocked</span>' : '<button class="b soft sm2" data-bm="' + m + '">Block</button>') + '</div>'; }).join('');
        lines.push('<div class="card" style="margin:8px 0;padding:4px 14px">' + rowsHtml + '</div>'); o.innerHTML = lines.join('');
        plain += 'On Wi-Fi: ' + on.join(', ') + '\n';
        o.querySelectorAll('button[data-bm]').forEach((bb) => bb.onclick = async () => { bb.disabled = true; try { const r = await blockDevice(bb.dataset.bm, true); toast(r.ok && r.on ? 'Blocked' : 'The router did not accept it', 3500); bb.replaceWith(Object.assign(document.createElement('span'), { className: 'chip blocked', textContent: r.ok ? 'Blocked' : 'Failed' })); } catch (e) { toast(e.message); bb.disabled = false; } });
      } catch (e) { /* names are optional */ }
      if (!leaks.length) say('None of the blocked devices are on Wi-Fi.', 'okc');
      else {
        say(leaks.length + ' blocked device(s) are still on Wi-Fi: ' + leaks.map((x) => PV(getNicks()[x.mac] || x.mac)).join(', ') + '. The filter stops devices joining; it does not disconnect ones already online.', 'err');
        lines.push('<div style="margin-top:10px"><button class="b bad full" id="kick">Restart Wi-Fi to cut them off</button><div class="sm" style="margin-top:6px">Everyone on Wi-Fi drops for a few seconds and rejoins. Same as saving your Wi-Fi settings again; name and password stay the same.</div></div>'); o.innerHTML = lines.join('');
        $('#kick').onclick = async () => {
          const k = $('#kick'); if (k.dataset.c !== '1') { k.dataset.c = '1'; k.textContent = 'Tap again to confirm'; return; }
          k.disabled = true; k.textContent = 'Restarting Wi-Fi…';
          try {
            const r = await api('GET', '/html/amp/wlanbasic/WlanBasic.asp', BRH); const ob = parseObjs(r.body);
            const ww = ob.find((x) => x.type === 'stWlan' && /WLANConfiguration\.1$/.test(x.f[0] || '')); const kk = ob.find((x) => x.type === 'stPreSharedKey' && /WLANConfiguration\.1\./.test(x.f[0] || ''));
            if (!ww || !ww.f[3] || !kk || !kk.f[1]) throw new Error('Could not read the Wi-Fi name and password, nothing changed');
            await writeWifi(ww.f[3], kk.f[1]);
            k.textContent = 'Waiting for devices to rejoin…'; await sleep(25000);
            const on2 = await assocMacs(); const still = leaks.filter((x) => on2.includes(x.mac));
            if (!still.length) say('Cut off. The blocked device(s) are no longer on Wi-Fi.', 'okc');
            else say('Still on Wi-Fi after the restart: ' + still.map((x) => PV(x.mac)).join(', ') + '. The router is NOT enforcing the filter for these. Tap Copy and send me this.', 'err');
            const cp = document.createElement('button'); cp.className = 'b ghost sm2'; cp.textContent = 'Copy result'; cp.onclick = () => copyText(plain); o.appendChild(cp);
          } catch (e) { say(esc(e.message), 'err'); }
          k.hidden = true;
        };
      }
    } catch (e) { say(esc(e.message), 'err'); }
    b.disabled = false;
  };
  $('#force').onclick = async () => {
    const b = $('#force'), o = $('#chkout');
    if (b.dataset.c !== '1') { b.dataset.c = '1'; b.textContent = 'Tap again. Wi-Fi restarts once and takes about a minute'; return; }
    b.disabled = true; o.hidden = false; const L = [];
    const log = (t) => { L.push(t); o.innerHTML = '<pre class="pv" style="max-height:none">' + esc(L.join('\n')) + '</pre>'; };
    try {
      log('UI ' + UI_VER + ' · ' + new Date().toString());
      let w = await loadWBlocked();
      log('Wi-Fi filter: ' + stateText(w.st) + ', ' + w.list.length + ' entries');
      (w.body || '').split(/\r?\n/).forEach((l) => { if (/WIFIName|SSIDnum|stWlanMacFilter\(|enableFilter\s*=|Mode\s*=|length\s*>=|MaxNum|max/i.test(l) && !/function|\.css/.test(l)) log('  page: ' + l.trim().slice(0, 200)); });
      const macs = Array.from(new Set(w.list.map((x) => x.mac)));
      const on0 = await assocMacs(); const leaks = macs.filter((m) => on0.includes(m));
      log('On Wi-Fi now: ' + on0.length + ' · blocked and online: ' + (leaks.join(', ') || 'none'));
      if (!leaks.length) log('Nothing to fix: no blocked device is online right now.');
      else {
        for (const m of leaks) {
          for (const e of w.list.filter((x) => x.mac === m)) { log('  removing entry: ' + e.f.join(' | ').slice(0, 160)); await wRemove(e.domain); await sleep(700); }
          let r = await wAdd(m); if (!r.ok) { await sleep(1000); r = await wAdd(m); }
          log('Re-added ' + m + ': ' + (r.ok ? 'ok (SSID form ' + r.form + ')' : 'FAILED, the router did not take it'));
        }
        let st = await setWFilter('off'); log('Filter off: ' + stateText(st));
        st = await setWFilter('block'); log('Filter blocklist: ' + stateText(st));
        for (const m of leaks) { try { const r = await blockDevice(m, false); log('Cable filter ' + m + ': ' + (r.ok ? 'added' : 'not added') + ', filter ' + (r.on ? 'on' : 'off')); } catch (e) { log('Cable filter error: ' + e.message); } }
        const r = await api('GET', '/html/amp/wlanbasic/WlanBasic.asp', BRH); const ob = parseObjs(r.body);
        const ww = ob.find((x) => x.type === 'stWlan' && /WLANConfiguration\.1$/.test(x.f[0] || '')); const kk = ob.find((x) => x.type === 'stPreSharedKey' && /WLANConfiguration\.1\./.test(x.f[0] || ''));
        if (!ww || !ww.f[3] || !kk || !kk.f[1]) log('Wi-Fi restart skipped: could not read the Wi-Fi name and password');
        else { await writeWifi(ww.f[3], kk.f[1]); log('Wi-Fi restarted. Waiting 25 s…'); await sleep(25000); }
        const on1 = await assocMacs(); const still = leaks.filter((m) => on1.includes(m));
        log(still.length ? 'STILL ONLINE after everything: ' + still.join(', ') : 'DONE: the blocked devices are off Wi-Fi.');
        const w2 = await loadWBlocked(); log('Filter now: ' + stateText(w2.st) + ', ' + w2.list.length + ' entries');
        w2.list.forEach((e) => log('  entry: ' + e.f.join(' | ').slice(0, 200)));
      }
    } catch (e) { log('Error: ' + e.message); }
    try { if (window.ONT && ONT.copy) ONT.copy(L.join('\n')); toast('Result copied. Paste it to me.', 5000); } catch (e) {}
    b.hidden = true;
  };
  const ipDraw = async () => {
    try {
      const st = await ipLoad(); const h = $('#iprules'); if (!h) return;
      h.innerHTML = '<div class="sm" style="margin-top:12px">Firewall: ' + (st.on ? 'on' : 'off') + ' · ' + st.rules.length + ' rule(s)</div>' + st.rules.map((x, i) => '<div class="row"><div class="grow"><div class="name pv">' + esc(x.src + (x.src2 && x.src2 !== x.src ? ' – ' + x.src2 : '')) + '</div><div class="sm">' + esc(x.dir + ' · ' + x.action) + '</div></div><button class="b soft sm2" data-ir="' + i + '">Restore</button></div>').join('');
      h.querySelectorAll('button[data-ir]').forEach((b) => b.onclick = async () => {
        if (b.dataset.c !== '1') { b.dataset.c = '1'; b.textContent = 'Sure?'; return; }
        try { await ipRemove(st.rules[+b.dataset.ir].domain); await sleep(1500); toast('Rule removed'); ipDraw(); } catch (e) { toast(e.message); }
      });
    } catch (e) { /* optional */ }
  };
  ipDraw();
  (async () => {
    let devs = []; try { devs = (await loadDevices()).filter((d) => d.mac); } catch (e) { /* optional */ }
    const sel = $('#mdev'); if (!sel) return;
    sel.innerHTML = devs.map((d, i) => '<option value="' + i + '">' + esc((nicks[d.mac.toLowerCase()] || d.name || d.devType || 'Unknown') + ' · ' + (d.ip || 'no ip') + (d.online ? ' · online' : '')) + '</option>').join('') || '<option>No devices read</option>';
    const out = $('#mout');
    const state = async (d) => {
      const w = await loadWBlocked(); const ip = await ipLoad(); const on = await assocMacs().catch(() => []);
      return 'Router now holds for ' + d.mac + ':\n- Wi-Fi filter: ' + (w.st.on ? 'on' : 'OFF') + ', this MAC listed: ' + (w.list.some((x) => x.mac === d.mac.toLowerCase()) ? 'yes' : 'no') + '\n- Firewall: ' + (ip.on ? 'on' : 'OFF') + ', rules for ' + (d.ip || '?') + ': ' + ip.rules.filter((x) => d.ip && ipMine(x, d.ip)).length + ' of 2\n- Still shown as connected to Wi-Fi: ' + (on.includes(d.mac.toLowerCase()) ? 'yes' : 'no') + '\nNow test internet on that phone (open a new web page, then YouTube).';
    };
    const run = (id, fn) => { const b = $(id); if (b) b.onclick = async () => { const d = devs[+sel.value]; if (!d) return; b.disabled = true; const lg = []; out.textContent = 'Working…'; try { await fn(d, (t) => { lg.push(t); out.textContent = lg.join('\n'); }); out.textContent = lg.join('\n') + '\n\n' + await state(d); } catch (e) { const det = 'UI ' + UI_VER + ' · method test failed · ' + new Date().toString() + '\n' + lg.join('\n') + '\nError: ' + e.message + '\nLast request: ' + (lastWrite ? JSON.stringify(lastWrite) : 'none'); out.textContent = det; try { if (window.ONT && ONT.copy) ONT.copy(det); } catch (e2) { /* ignore */ } } b.disabled = false; }; };
    run('#ma', async (d, log) => { const r = await blockDevice(d.mac, true); log('Wi-Fi filter: ' + (r.ok ? 'added' : 'router did not accept it') + ', filter ' + (r.on ? 'on' : 'off')); });
    run('#mb', async (d, log) => { const r = await ipCut(d.ip, log); log(r.ok ? 'Firewall cut applied' : r.undone ? 'Undone: your own phone lost internet' : 'Not applied'); });
    run('#mc', async (d, log) => { const r = await blockDevice(d.mac, true); log('Wi-Fi filter: ' + (r.ok ? 'added' : 'not accepted')); const c = await ipCut(d.ip, log); log(c.ok ? 'Firewall cut applied' : c.undone ? 'Undone: your own phone lost internet' : 'Firewall cut not applied'); });
    run('#md', async (d, log) => { const ok = await pcBind(d.mac); log('Parental control cut: ' + (ok ? 'applied' : 'router did not accept it')); });
    run('#mu', async (d, log) => { try { await unblockAny(d.mac); log('Removed from the Wi-Fi/cable filter'); } catch (e) { log('Not in a filter list'); } const n = await ipUncut(d.ip || ''); log('Firewall rules removed: ' + n); });
  })();
  $('#ipcut').onclick = async () => {
    const b = $('#ipcut'), o = $('#ipout'); if (b.dataset.c !== '1') { b.dataset.c = '1'; b.textContent = 'Tap again to confirm'; return; }
    b.disabled = true; o.hidden = false; const L = []; const log = (t) => { L.push(t); o.innerHTML = '<pre class="pv" style="max-height:none">' + esc(L.join('\n')) + '</pre>'; };
    try {
      log('UI ' + UI_VER + ' · ' + new Date().toString());
      const w = await loadWBlocked(); const macs = Array.from(new Set(w.list.map((x) => x.mac)));
      const devs = await loadDevices();
      const targets = macs.map((m) => devs.find((d) => d.mac && d.mac.toLowerCase() === m)).filter((d) => d && d.ip);
      log('Blocked devices: ' + macs.length + ' · with a known IP: ' + targets.length);
      if (!targets.length) log('None of the blocked devices has an IP right now (they have to be connected once for the router to know it).');
      for (const d of targets) { log('— ' + d.mac + ' ' + d.ip); const r = await ipCut(d.ip, log); log(r.ok ? 'CUT: ' + d.ip : 'NOT cut: ' + d.ip); if (r.undone) break; }
    } catch (e) { log('Error: ' + e.message); }
    try { if (window.ONT && ONT.copy) ONT.copy(L.join('\n')); toast('Result copied. Paste it to me.', 5000); } catch (e) {}
    b.hidden = true; ipDraw();
  };
  swHandler('wsw', true); swHandler('lsw', false);
  $('#add').onclick = async () => {
    const mac = $('#mac').value.trim();
    if (!MAC_RE.test(mac)) return toast('That is not a valid MAC address');
    const b = $('#add'); b.disabled = true; b.textContent = 'Working…';
    try {
      const r = await blockDevice(mac, true);
      toast(r.ok && r.on ? 'Blocked on Wi-Fi' : r.ok ? 'Added, but the filter is off' : 'The router did not accept it', 5000);
      go(current === 'blocktools' ? 'blocktools' : 'block');
    } catch (e) { toast(e.message); b.disabled = false; b.textContent = 'Block on Wi-Fi'; }
  };
  document.querySelectorAll('button[data-u]').forEach((b) => b.onclick = async () => {
    if (b.dataset.c !== '1') { b.dataset.c = '1'; b.textContent = 'Sure?'; return; }
    try {
      const e = (b.dataset.k === 'w' ? wl.list : lan)[+b.dataset.u];
      if (b.dataset.k === 'w') await wRemove(e.domain); else await unblockMac(e.mac);
      const t = jget('timers', {}); delete t[e.mac]; jset('timers', t); toast('Removed'); go(current === 'blocktools' ? 'blocktools' : 'block');
    } catch (e) { toast(e.message); }
  });
};

/* ------------------------------------------------------------ more */
const SCAN = [
  '/html/amp/opticinfo/opticinfo.asp', '/html/ssmp/opticinfo/opticinfo.asp', '/html/status/opticinfo.asp',
  '/html/ssmp/deviceinfo/deviceinfo.asp', '/html/bbsp/waninfo/waninfo.asp', '/html/bbsp/wan/wan.asp', '/html/bbsp/common/GetWanInfo.asp',
  '/html/bbsp/dhcpservercfg/dhcpservercfg.asp', '/html/bbsp/dns/dns.asp', '/html/bbsp/portmapping/portmapping.asp', '/html/bbsp/dmz/dmz.asp',
  '/html/amp/wlanbasic/WlanBasic.asp', '/html/amp/wlanadvance/wlanadvance.asp', '/html/amp/common/wlan_list.asp',
  '/html/ssmp/devmanage/devmanage.asp', '/html/ssmp/accoutcfg/accountcfg.asp', '/html/ssmp/syslog/syslog.asp', '/html/ssmp/time/time.asp',
];
// Walks the router's pages (menu first, then every page those pages link to) and reports everything that could block or cut off a device.
async function chgLogText() {
  const r = await api('GET', '/html/ssmp/userlog/normallogview.asp', BRH); const body = (r.body || '').replace(/&#40;/g, '(').replace(/&#41;/g, ')').replace(/&#58;/g, ':');
  const lines = Array.from(new Set(body.split(/\r?\n/).map((x) => x.trim()).filter((x) => /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \[/.test(x))));
  const cfg = lines.filter((x) => /操作类型|OperType|Operation/i.test(x)); const mac = cfg.filter((x) => /MacFilter/i.test(x)); const rest = cfg.filter((x) => !/MacFilter/i.test(x));
  const other = lines.filter((x) => !cfg.includes(x) && /reboot|restart|reset|restore|factory|upgrade|default|重启|复位|恢复|升级|出厂|断电|power/i.test(x));
  const ips = {}; cfg.forEach((x) => { const m = /\((\d+\.\d+\.\d+\.\d+)\)/.exec(x); if (m) ips[m[1]] = (ips[m[1]] || 0) + 1; });
  return 'Log lines: ' + lines.length + ' · setting changes: ' + cfg.length + ' (blocking: ' + mac.length + ') · from: ' + Object.keys(ips).map((k) => k + ' x' + ips[k]).join(', ') + '\n\n--- setting changes except blocking ---\n' + (rest.join('\n') || '(none)') + '\n\n--- reboot / reset / upgrade lines ---\n' + (other.slice(0, 80).join('\n') || '(none)') + '\n\n--- first 12 and last 12 log lines ---\n' + lines.slice(0, 12).concat(['...'], lines.slice(-12)).join('\n');
}
// One scan of everything: change log, signal per device, neighbour networks, then every settings page of the router (passwords hidden).
async function fullScan() {
  const b = $('#scanall'), st = $('#scanst'); b.disabled = true; const R = []; const seen = new Set(); const queue = [];
  const add = (p) => { p = '/' + String(p).replace(/^\/+/, '').split('?')[0]; if (/\.(asp|html?)$/i.test(p) && !seen.has(p) && !/GetRandCount|GetLanUser|refreshTime|logout|reboot|restore|upgrade|reset|normallogview|syslog/i.test(p)) { seen.add(p); queue.push(p); } };
  ['/html/amp/wlanbasic/WlanBasic.asp', '/html/amp/wlanadv/WlanAdvance.asp', '/html/amp/wificovercfg/wifiCover.asp', '/html/amp/wlaninfo/wlaninfo.asp', '/html/ssmp/deviceinfo/deviceinfo.asp', '/html/bbsp/dhcpservercfg/dhcp2.asp', '/html/bbsp/lanaddress/lanaddress.asp', '/html/bbsp/wan/wan.asp', '/html/bbsp/macfilter/macfilter.asp', '/html/bbsp/wlanmacfilter/wlanmacfilter.asp', '/html/bbsp/ipincoming/ipincoming.asp', '/frame.asp'].forEach(add);
  SCAN.forEach(add);
  const KEEP = /new\s+st\w+\(|^\s*var\s+\w+\s*=\s*(new\s|\d|'|")|^\s*\w+\s*=\s*new\s+st|enableFilter|Mode\s*=/;
  const SKIP = /function\s|language\[|stTableTileInfo|^\s*this\.|\.css|<td|<input|<script/;
  const SECRET = /PreSharedKey|WEPKey|WpsPin|pass(word)?|PPPoE|X_HW_Web|AccountInfo|stAccount|Username|UserName/i;
  const mask = (l) => SECRET.test(l) ? l.replace(/("[^"]*",\s*)("[^"]*")/g, (m, p1, p2) => p1 + '"***"').slice(0, 160) + '   [values hidden]' : l;
  let n = 0, errs = 0;
  let head = 'UI ' + UI_VER + ' · ' + new Date().toString() + '\n';
  const sect = [];
  try { st.textContent = 'Reading the router change log…'; sect.push('=== ROUTER CHANGE LOG ===\n' + await chgLogText()); } catch (e) { sect.push('=== ROUTER CHANGE LOG ===\nerror: ' + e.message); }
  try { st.textContent = 'Reading signal per device…'; sect.push('=== SIGNAL AND SPEED PER DEVICE (router side, 3 reads) ===\n' + await sigReport()); } catch (e) { sect.push('=== SIGNAL ===\nerror: ' + e.message); }
  try { st.textContent = 'Reading nearby networks…'; const r = await api('POST', '/html/amp/wlaninfo/getneighbourAPinfo.asp', Object.assign({}, BRH, FORM), ''); sect.push('=== NEARBY WI-FI NETWORKS ===\n' + (r.body || '').trim().slice(0, 3000)); } catch (e) { sect.push('=== NEARBY ===\nerror: ' + e.message); }
  try {
    while (queue.length && n < 120) {
      const p = queue.shift(); n++; st.textContent = 'Settings page ' + n + ' (' + queue.length + ' to go)';
      let r; try { r = await api('GET', p, BRH); } catch (e) { errs++; continue; }
      const body = r.body || '';
      if (r.status !== 200 || body.length < 300 || /<title>\s*Waiting/i.test(body)) continue;
      body.replace(/["'(=]\s*((?:\/)?html\/[A-Za-z0-9_\/.-]+\.(?:asp|html?))/g, (m, x) => { add(x); return m; });
      const keep = []; body.split(/\r?\n/).forEach((l, i) => { const t = l.trim(); if (t.length > 2 && KEEP.test(t) && !SKIP.test(t)) keep.push((i + 1) + ': ' + mask(t).slice(0, 1500)); });
      R.push('## ' + p + ' [' + body.length + ' bytes]\n' + keep.slice(0, 80).join('\n'));
      await sleep(100);
    }
  } catch (e) { R.push('Stopped: ' + (e.message || e)); }
  const rep = head + '\n' + sect.join('\n\n') + '\n\n=== EVERY SETTINGS PAGE (' + R.length + ' pages) ===\n' + R.join('\n\n');
  try { if (window.ONT && ONT.copy) ONT.copy(rep); } catch (e) { /* ignore */ }
  st.textContent = 'Done. ' + R.length + ' pages, ' + Math.round(rep.length / 1024) + ' KB. Copied: paste it to me.'; b.disabled = false;
}


/* ------------------------------------------------------------ router settings viewer (read only) */
const SET_CATS = [
  { id: 'wifi', name: 'Wi-Fi', desc: 'Name, security, channel, mode, power, schedule, weak-signal switching', pages: [
    ['/html/amp/wlanbasic/WlanBasic.asp', 'Wi-Fi basic and security'], ['/html/amp/wlanadv/WlanAdvance.asp', 'Wi-Fi advanced radio'], ['/html/amp/wificovercfg/wifiCover.asp', 'Weak-signal switching (Wi-Fi Cover)'],
    ['/html/amp/wlaninfo/wlaninfo.asp', 'Wi-Fi status'], ['/html/amp/wifische/WlanSchedule.asp', 'Wi-Fi schedule'], ['/html/amp/common/wlan_list.asp', 'Wi-Fi networks list']] },
  { id: 'lan', name: 'Network (LAN and DHCP)', desc: 'Router address, DHCP, reserved addresses, devices, ports', pages: [
    ['/html/bbsp/lanaddress/lanaddress.asp', 'LAN address'], ['/html/bbsp/dhcpservercfg/dhcp2.asp', 'DHCP server'], ['/html/bbsp/dhcpinfo/dhcpinfo.asp', 'DHCP status'], ['/html/bbsp/dhcp/dhcp.asp', 'DHCP settings'],
    ['/html/bbsp/dhcpstatic/dhcpstatic.asp', 'DHCP static'], ['/html/bbsp/dhcpstaticaddr/dhcpstaticaddress.asp', 'Reserved addresses'], ['/html/bbsp/userdevinfo/userdevinfo.asp', 'Connected devices'],
    ['/html/bbsp/arp/arp.asp', 'ARP table'], ['/html/amp/ethinfo/ethinfo.asp', 'Ethernet ports']] },
  { id: 'wan', name: 'Internet and DNS', desc: 'Internet connection, DNS, dynamic DNS, optical line', pages: [
    ['/html/bbsp/wan/wan.asp', 'Internet connection (WAN)'], ['/html/bbsp/waninfo/waninfo.asp', 'Internet status'], ['/html/bbsp/dnsconfiguration/dnshosts.asp', 'DNS'], ['/html/bbsp/ddns/ddns.asp', 'Dynamic DNS'], ['/html/amp/opticinfo/opticinfo.asp', 'Optical line signal']] },
  { id: 'filter', name: 'Filters and access control', desc: 'MAC filter, Wi-Fi MAC filter, IP filter, parental control, remote access', pages: [
    ['/html/bbsp/macfilter/macfilter.asp', 'MAC filter (cable)'], ['/html/bbsp/wlanmacfilter/wlanmacfilter.asp', 'MAC filter (Wi-Fi)'], ['/html/bbsp/ipincoming/ipincoming.asp', 'IP filter (incoming)'], ['/html/bbsp/acl/acl.asp', 'Remote access (WAN allow list)'],
    ['/html/bbsp/parentalctrl/parentalctrlstatus.asp', 'Parental control status'], ['/html/bbsp/parentalctrl/parentalctrlmac.asp', 'Parental control devices'], ['/html/bbsp/parentalctrl/parentalctrltemplate.asp', 'Parental control templates'],
    ['/html/bbsp/parentalctrl/parentalctrltime.asp', 'Parental control times'], ['/html/bbsp/parentalctrl/parentalctrlurl.asp', 'Parental control web addresses']] },
  { id: 'fw', name: 'Firewall and ports', desc: 'Port forwarding, DMZ, port triggering, UPnP', pages: [
    ['/html/bbsp/portmapping/portmapping.asp', 'Port forwarding'], ['/html/bbsp/dmz/dmz.asp', 'DMZ'], ['/html/bbsp/porttrigger/porttrigger.asp', 'Port triggering'], ['/html/bbsp/upnp/upnp.asp', 'UPnP']] },
  { id: 'sys', name: 'System', desc: 'Device info, LEDs, accounts, management, diagnostics', pages: [
    ['/html/ssmp/deviceinfo/deviceinfo.asp', 'Device info'], ['/html/ssmp/ledcfg/ledcfg.asp', 'LEDs'], ['/html/ssmp/accoutcfg/account.asp', 'Accounts'], ['/html/ssmp/apm/apmcfg.asp', 'Access management'],
    ['/html/ssmp/bss/bssinfo.asp', 'Carrier info'], ['/html/ssmp/usbftp/usbhost.asp', 'USB'], ['/html/ssmp/cfgfile/cfgfileroot.asp', 'Config file'], ['/html/bbsp/maintenance/diagnosecommon.asp', 'Diagnose']] },
];
let setCatId = 'wifi';
const SECRETF = /pass|psk|key|pin$|pin_|secret|pwd|user.?name|account|token/i;
const nice = (t) => String(t).replace(/^st/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^X HW /, '').trim();
async function readSettingsPage(path) {
  const r = await api('GET', path, BRH); const body = r.body || '';
  if (r.status !== 200 || body.length < 300 || /<title>\s*Waiting/i.test(body)) return null;
  const sig = {}; body.replace(/function\s+(st\w+)\s*\(([^)]*)\)/g, (m, n, a) => { sig[n] = a.split(',').map((x) => x.trim()); return m; });
  const groups = {}; const cnt = {};
  parseObjs(body).forEach((o) => {
    if (!/^st/.test(o.type) || o.f.length < 2) return;
    const names = sig[o.type] || []; const hide = /PreSharedKey|WEPKey|Account|Password|Wps/i.test(o.type);
    const rows = [];
    o.f.forEach((v, i) => { const n = names[i] || 'field ' + (i + 1); if (i === 0 && /^InternetGatewayDevice\./.test(v)) return; if (v === '' || v === undefined) return; rows.push([nice(n), hide || SECRETF.test(n) ? '••••' : v]); });
    if (rows.length) { const k = o.type; cnt[k] = (cnt[k] || 0) + 1; (groups[k] = groups[k] || []).push({ dom: (o.f[0] || '').replace(/^InternetGatewayDevice\./, ''), rows }); }
  });
  const sc = []; const SK = /Flag|UserType|Frame|menuID|Telmex|Pccw|Bjcu|^cfg|curWeb|^Max|Show|Column|Language|CurrentBin|^list$|^index|^first|^last|Cfgmode|^is[A-Z]/i; const SG = /Dns|Lease|Enable|Mode|Policy|Right|Addr|Mask|Gateway|Server|Mac|Port|Level|Ssid|Channel|Power|Name$|Time$/i;
  body.split(/\r?\n/).forEach((l) => { const m = l.match(/^\s*var\s+(\w+)\s*=\s*(?:'([^']{0,80})'|"([^"]{0,80})"|(-?\d+))\s*;?\s*$/); if (m && !SK.test(m[1]) && SG.test(m[1])) { const v = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4]; if (v !== '' && !SECRETF.test(m[1])) sc.push([nice(m[1]), v]); } });
  return { groups, sc };
}
views.settings = async function () {
  $('#sub').textContent = 'Read only';
  $('#view').innerHTML = '<div class="sm" style="margin:0 8px 12px">Everything below is read straight from the router. Nothing here can change a setting. Passwords are hidden.</div><div class="card">' +
    SET_CATS.map((c) => '<div class="row tap" data-c="' + c.id + '"><div class="grow"><div class="name">' + esc(c.name) + '</div><div class="sm">' + esc(c.desc) + '</div></div><span class="chev">›</span></div>').join('') + '</div>';
  document.querySelectorAll('[data-c]').forEach((el) => { el.onclick = () => { setCatId = el.dataset.c; go('setcat'); }; });
};
views.setcat = async function (alive) {
  const cat = SET_CATS.find((c) => c.id === setCatId) || SET_CATS[0];
  $('#sub').textContent = cat.name;
  $('#view').innerHTML = '<div style="margin:0 0 6px"><button class="b ghost" id="sback" style="padding-left:0">‹ All settings</button></div><div id="sc"></div><div class="sm" id="sst" style="margin:8px">Reading ' + cat.pages.length + ' pages from the router…</div>';
  $('#sback').onclick = () => go('settings');
  let n = 0;
  for (const [path, label] of cat.pages) {
    if (!alive()) return;
    let d = null; try { d = await readSettingsPage(path); } catch (e) { d = null; }
    n++; if ($('#sst')) $('#sst').textContent = n < cat.pages.length ? 'Reading… ' + n + ' of ' + cat.pages.length : '';
    let html = '';
    if (d) {
      Object.keys(d.groups).forEach((t) => { const arr = d.groups[t]; html += '<div class="sm" style="margin:10px 0 2px;font-weight:600">' + esc(nice(t)) + (arr.length > 1 ? ' (' + arr.length + ')' : '') + '</div>' + arr.map((g, gi) => (arr.length > 1 ? '<div class="sm" style="margin:8px 0 0;opacity:.7">#' + (gi + 1) + '</div>' : '') + g.rows.map((r) => '<div class="kv"><span>' + esc(r[0]) + '</span><span style="text-align:right;word-break:break-all;max-width:60%">' + esc(r[1]) + '</span></div>').join('')).join(''); });
      if (d.sc.length) html += '<div class="sm" style="margin:10px 0 2px;font-weight:600">Values</div>' + d.sc.map((r) => '<div class="kv"><span>' + esc(r[0]) + '</span><span style="text-align:right;word-break:break-all;max-width:60%">' + esc(r[1]) + '</span></div>').join('');
    }
    if (!html) html = '<div class="sm">' + (d ? 'Nothing set on this page.' : 'This router does not have this page, or it could not be read.') + '</div>';
    const wrap = document.createElement('div'); wrap.innerHTML = '<div class="sec">' + esc(label) + '</div><div class="card pad">' + html + '</div>';
    if ($('#sc')) $('#sc').appendChild(wrap);
  }
};


/* ------------------------------------------------------------ router settings you can change (requests copied from the router's own portal) */
const PCT = '/html/bbsp/parentalctrl/';
const PCTR = 'RequestFile=html/bbsp/parentalctrl/parentalctrltemplate.asp';
const TPL = 'InternetGatewayDevice.X_HW_Security.ParentalCtrl.Templates.1';
const confirm2 = (b, label, fn) => { b.onclick = async () => { if (b.dataset.c !== '1') { b.dataset.c = '1'; b.textContent = 'Tap again to confirm'; setTimeout(() => { if (b.dataset.c === '1') { b.dataset.c = ''; b.textContent = label; } }, 5000); return; } b.dataset.c = ''; b.disabled = true; b.textContent = 'Working…'; try { await fn(); } catch (e) { toast(e.message, 5000); } b.disabled = false; b.textContent = label; }; };
views.rset = async function (alive) {
  $('#sub').textContent = 'Router settings';
  let c = null; try { c = await chanRead(); } catch (e) { /* shown as unknown */ }
  let pcl = []; try { pcl = await pcList(); } catch (e) { /* optional */ }
  let devs = []; try { devs = (await loadDevices()).filter((d) => d.mac); } catch (e) { /* optional */ }
  if (!alive()) return;
  const nm = getNicks(); const nameOf = (m) => { const d = devs.find((x) => x.mac.toLowerCase() === m); return nm[m] || (d && (d.name || d.devType)) || 'Unknown device'; };
  const chOpts = '<option value="0">Auto</option>' + [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((n) => '<option value="' + n + '">' + n + '</option>').join('');
  $('#view').innerHTML =
    '<div class="sec">Internet cut-off · parental control</div><div class="card pad"><div class="sm" style="margin:0 0 8px">Devices listed here have no internet but stay joined to Wi-Fi. This is what Block uses.</div>' +
    (pcl.length ? pcl.map((x) => '<div class="row"><div class="grow"><div class="name">' + PV(nameOf(x.mac)) + '</div><div class="sm">' + PV(x.mac) + '</div></div><button class="b soft sm2" data-pu="' + x.mac + '">Remove</button></div>').join('') : '<div class="sm">No device is cut off.</div>') +
    '<label>Cut off a device</label><select class="pv" id="pcdev">' + devs.map((d, i) => '<option value="' + i + '">' + esc((nm[d.mac.toLowerCase()] || d.name || d.devType || 'Unknown') + ' · ' + (d.ip || '')) + '</option>').join('') + '</select><div style="margin-top:10px"><button class="b full" id="pcadd">Cut off internet</button></div></div>' +
    '<div class="sec">Allowed internet time · template</div><div class="card pad"><div class="sm" style="margin:0 0 8px">Devices in the list above can only use internet inside this window, every day. Keep it tiny so they are cut off the rest of the day.</div><div class="kv" style="border-top:0"><span>From</span><input class="pv" id="pt1" type="time" value="03:00" style="max-width:130px"></div><div class="kv"><span>To</span><input class="pv" id="pt2" type="time" value="03:02" style="max-width:130px"></div><div style="margin-top:10px"><button class="b soft full" id="ptsave">Save window</button></div></div>' +
    '<div class="sec">Blocked websites · template</div><div class="card pad"><div class="sm" style="margin:0 0 8px">Websites blocked for devices in the cut-off list (URL filter, blacklist).</div><div class="row"><div class="grow">URL filter</div><button class="b soft sm2" id="ufon">Turn on</button> <button class="b soft sm2" id="ufoff">Turn off</button></div><label>Add a website</label><input class="pv" id="ufurl" placeholder="example.com" autocapitalize="off"><div style="margin-top:10px"><button class="b soft full" id="ufadd">Add website</button></div></div>' +
    '<div class="sec">Wi-Fi radio · 2.4 GHz</div><div class="card pad"><div class="kv" style="border-top:0"><span>Now</span><span>' + esc(c ? ('channel ' + c.setting + ' · ' + c.width + ' · power ' + c.power + '% · ' + c.std) : 'could not read') + '</span></div>' +
    '<label>Channel</label><select class="pv" id="rch">' + chOpts + '</select><label>Channel width (HT20 / HT40)</label><select class="pv" id="rw"><option value="1">20 MHz</option><option value="0">20/40 MHz auto</option></select><label>Transmit power (%)</label><select class="pv" id="rp"><option>100</option><option>80</option><option>60</option><option>40</option><option>20</option></select><label>Mode (802.11 standard)</label><select class="pv" id="rs"><option value="11bgn">11b/g/n</option><option value="11n">11n only</option><option value="11g">11g</option></select>' +
    '<div class="sm" style="margin:10px 0">Keeps beacon 100, DTIM 1, RTS 2346, fragment 2346, region CN, as on the router today. Wi-Fi may drop for a few seconds.</div><button class="b full" id="rsave">Apply radio settings</button></div>' +
    '<div class="sec">System</div><div class="card pad"><div class="row"><div class="grow">Energy saving mode</div><button class="b soft sm2" id="pson">On</button> <button class="b soft sm2" id="psoff">Off</button></div><div style="margin-top:12px"><button class="b soft full" id="cfgsave">Save configuration (no restart)</button></div><div class="sm" style="margin-top:8px">Writes the settings to the router memory so they survive a power cut.</div></div>' +
    '<div class="sec">Everything the router holds</div><div class="card"><div class="row tap" id="rsall"><div class="grow"><div class="name">All settings, read only</div><div class="sm">Every page on the router, by category.</div></div><span class="chev">›</span></div></div>';
  if (c && c.cfg) { const ch = c.cfg[8] === '1' ? '0' : c.cfg[5]; if ($('#rch').querySelector('option[value="' + ch + '"]')) $('#rch').value = ch; $('#rw').value = c.cfg[9] === '1' ? '1' : '0'; if ([...$('#rp').options].some((o) => o.value === c.power)) $('#rp').value = c.power; if ([...$('#rs').options].some((o) => o.value === c.std)) $('#rs').value = c.std; }
  $('#rsall').onclick = () => go('settings');
  document.querySelectorAll('[data-pu]').forEach((b) => b.onclick = async () => { b.disabled = true; try { await pcUnbind(b.dataset.pu); const left = (await pcList()).some((x) => x.mac === b.dataset.pu); toast(left ? 'Still on. Try again.' : 'Removed', 3000); go('rset'); } catch (e) { toast(e.message); b.disabled = false; } });
  $('#pcadd').onclick = async () => { const d = devs[+$('#pcdev').value]; if (!d) return; const b = $('#pcadd'); b.disabled = true; try { const ok = await pcBind(d.mac); toast(ok ? 'Internet cut off for that device' : 'The router did not accept it', 4000); go('rset'); } catch (e) { toast(e.message); b.disabled = false; } };
  $('#ptsave').onclick = async () => { const a = $('#pt1').value, z = $('#pt2').value; if (!a || !z) return toast('Pick both times'); try { await postForm(PCT + 'set.cgi?x=' + TPL + '.Duration.1.&' + PCTR, { 'x.StartTime': a, 'x.EndTime': z, 'x.RepeatDay': '7,1,2,3,4,5,6' }); toast('Window saved: ' + a + ' to ' + z, 3500); } catch (e) { toast(e.message); } };
  const uf = (v) => async () => { try { await postForm(PCT + 'set.cgi?x=' + TPL + '&' + PCTR, { 'x.UrlFilterRight': v }); toast('URL filter ' + (v === '1' ? 'on' : 'off'), 3000); } catch (e) { toast(e.message); } };
  $('#ufon').onclick = uf('1'); $('#ufoff').onclick = uf('0');
  $('#ufadd').onclick = async () => { const u = $('#ufurl').value.trim().replace(/^https?:\/\//, ''); if (!u) return toast('Type a website'); try { await postForm(PCT + 'add.cgi?x=' + TPL + '.UrlFilter&' + PCTR, { 'x.UrlAddress': u }); toast('Website added', 3000); $('#ufurl').value = ''; } catch (e) { toast(e.message); } };
  confirm2($('#rsave'), 'Apply radio settings', async () => {
    const r = await postForm('/html/amp/wlanadv/set.cgi?x=InternetGatewayDevice.LANDevice.1.WLANConfiguration.1.X_HW_AdvanceConf&y=InternetGatewayDevice.LANDevice.1.WLANConfiguration.1&r=InternetGatewayDevice.LANDevice.1.WiFi.Radio.1&RequestFile=html/amp/wlanadv/WlanAdvance.asp', { 'y.Channel': $('#rch').value === '0' ? '1' : $('#rch').value, 'y.AutoChannelEnable': $('#rch').value === '0' ? '1' : '0', 'y.X_HW_HT20': $('#rw').value, 'y.RegulatoryDomain': 'CN', 'y.TransmitPower': $('#rp').value, 'y.X_HW_Standard': $('#rs').value, 'x.DtimPeriod': '1', 'x.BeaconPeriod': '100', 'x.RTSThreshold': '2346', 'x.FragThreshold': '2346' });
    await sleep(4000); const n = await chanRead().catch(() => null);
    toast(n ? 'Now: channel ' + n.setting + ' · ' + n.width + ' · ' + n.std : 'Sent (HTTP ' + r.status + '). Could not read back.', 6000); go('rset');
  });
  const ps = (v) => async () => { try { await postForm('/html/ssmp/apm/set.cgi?y=InternetGatewayDevice.X_HW_APMPolicy&RequestFile=html/ssmp/apm/apmcfg.asp', { 'y.EnablePowerSavingMode': v }); toast('Energy saving ' + (v === '1' ? 'on' : 'off'), 3000); } catch (e) { toast(e.message); } };
  $('#pson').onclick = ps('1'); $('#psoff').onclick = ps('0');
  $('#cfgsave').onclick = async () => { try { await postForm('/html/ssmp/cfgfile/set.cgi?x=InternetGatewayDevice.X_HW_DEBUG.SSP.DBSave&RequestFile=html/ssmp/cfgfile/cfgfileroot.asp', {}); toast('Configuration saved', 3000); } catch (e) { toast(e.message); } };
};

views.tools = async function () {
  $('#view').innerHTML =
    '<div id="mm1"><div class="sec">Appearance</div><div class="card pad"><div class="segc" id="thm"><button data-v="dark">Black</button><button data-v="light">Light</button><button data-v="auto">Auto</button></div></div>' +
    '<div class="sec">Router</div><div class="card pad">' +
    '<label style="margin-top:0">Address</label><input class="pv" id="host" value="' + esc(pref('host', '192.168.100.1')) + '" autocapitalize="off">' +
    '<label>Username</label><input class="pv" id="user" value="' + esc(pref('user', 'root')) + '" autocapitalize="off">' +
    '<label>Password</label><input class="pv" id="pass" type="password" value="' + esc(pref('pass', 'admin')) + '">' +
    '<div style="margin-top:16px"><button class="b full" id="save">Save</button></div></div></div>' +
    '<div id="dgwrap" hidden><div style="margin:8px 0 0"><button class="b ghost" id="dback" style="padding-left:0">‹ Back</button></div>' +
    '<div class="sec">Scan everything</div><div class="card pad"><div class="sm">Read-only. One scan of the whole router: its change log, signal per device, nearby networks and every settings page (passwords hidden). Takes about a minute. The result is copied for you. Paste it to me.</div><div style="margin-top:12px"><button class="b full" id="scanall">Scan everything</button></div><div class="sm" id="scanst" style="margin-top:10px"></div></div>' +
    '<div class="card"><div class="row tap" id="btools"><div class="grow"><div class="name">Blocking tools</div><div class="sm">Filter switches, check and fix, force block, cut internet by IP</div></div><span class="chev">›</span></div></div></div>' +
    '<div id="mm2"><div class="sec">Router settings</div><div class="card"><div class="row tap" id="rsopen"><div class="grow"><div class="name">Router settings</div><div class="sm">Internet cut-off, allowed time, blocked websites, Wi-Fi radio, energy saving. Changeable.</div></div><span class="chev">›</span></div></div><div class="sec">App</div><div class="card pad"><div class="kv"><span>UI version</span><span>' + UI_VER + '</span></div><div class="kv"><span>Update check</span><span id="uistat" style="font-weight:500;font-size:13px">' + esc(pref('uiStatus', 'not checked yet')) + '</span></div>' +
    '<div style="margin-top:12px" class="seg"><button class="b soft sm2" id="chk">Check for update</button><button class="b ghost sm2" id="rst">Reset UI</button></div></div>' +
    '<div class="card"><div class="row tap" id="dopen"><div class="grow"><div class="name">Diagnostics</div><div class="sm">Bug-testing tools</div></div><span class="chev">›</span></div></div></div>';
  $('#rsopen').onclick = () => go('rset');
  const showDiag = (on) => { $('#dgwrap').hidden = !on; $('#mm1').hidden = on; $('#mm2').hidden = on; $('#view').scrollTop = 0; };
  $('#btools').onclick = () => go('blocktools');
  $('#scanall').onclick = fullScan;
  $('#dopen').onclick = () => showDiag(true); $('#dback').onclick = () => showDiag(false);
  const markTheme = () => document.querySelectorAll('#thm button').forEach((b) => b.classList.toggle('on', b.dataset.v === pref('theme', 'dark')));
  markTheme();
  document.querySelectorAll('#thm button').forEach((b) => b.onclick = () => { setPref('theme', b.dataset.v); applyTheme(); markTheme(); });
  $('#save').onclick = () => {
    setPref('host', $('#host').value.trim()); setPref('user', $('#user').value.trim()); setPref('pass', $('#pass').value);
    loggedIn = false; toast('Saved');
  };
  $('#rst').onclick = () => ONT.resetUi();
  $('#chk').onclick = () => { if (ONT.checkUiNow) { $('#uistat').textContent = 'checking…'; ONT.checkUiNow(); } else toast('Needs the latest app install'); };
};

go('home');
