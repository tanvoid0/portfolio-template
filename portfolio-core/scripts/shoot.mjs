#!/usr/bin/env node
/**
 * Full-page screenshots of a running site's public pages, for demos and the
 * showcase manifest. Drives headless Chrome over the DevTools protocol.
 *
 *   pnpm shoot                                  # dev server on 4333 -> ../docs/screenshots
 *   pnpm shoot --url http://localhost:4333 --out ../docs/screenshots
 *
 *   pnpm shoot --dashboard     # also the dashboard: asks for the password (echo off)
 *
 * Hides the Astro dev toolbar and the analytics banner so neither lands in a
 * picture. The dashboard needs the owner's password, typed at the prompt and
 * never stored. The private record, applications and assistant history are not
 * shot, but the links page names who each link went to, so the pictures are
 * kept out of git. Look at one before you share it. Chrome or Edge must be installed; set
 * CHROME to use another binary.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const base = arg('--url', 'http://localhost:4333');
const out = resolve(arg('--out', '../docs/screenshots'));
const chromePath = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
].find((p) => p && existsSync(p));
if (!chromePath) throw new Error('No Chrome or Edge found. Set CHROME.');

// name, path, width, height, mobile
const shots = [
  ['site-01-home', '/', 1440, 900, false],
  ['site-02-projects', '/projects', 1440, 900, false],
  ['site-03-project-case-study', '/projects/portfolio-core', 1440, 900, false],
  ['site-04-experience', '/experience', 1440, 900, false],
  ['site-05-downloads', '/downloads', 1440, 900, false],
  ['site-06-home-mobile', '/', 390, 844, true],
];

const dashboard = process.argv.includes('--dashboard');
const dashShots = [
  ['dashboard-01-overview', '/dashboard'],
  ['dashboard-02-access-links', '/dashboard/tokens'],
  ['dashboard-03-agent-tokens', '/dashboard/agents'],
  ['dashboard-04-browsers', '/dashboard/browsers'],
  ['dashboard-05-github', '/dashboard/github'],
  ['dashboard-06-backup', '/dashboard/backup'],
].map(([n, p]) => [n, p, 1440, 900, false]);

let cookie;
if (dashboard) {
  let muted = false;
  const sink = new Writable({ write(c, e, d) { if (!muted) process.stdout.write(c, e); d(); } });
  const rl = createInterface({ input: process.stdin, output: sink, terminal: true });
  const ask = rl.question('Dashboard password: ');
  muted = true;
  const password = (await ask).trim();
  rl.close();
  process.stdout.write('\n');
  const res = await fetch(new URL('/api/auth/login', base), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }),
  });
  if (!res.ok) throw new Error(`Sign-in failed: ${res.status}`);
  cookie = res.headers.getSetCookie().find((c) => c.startsWith('__Host-pf_session='))?.split(';')[0].split('=').slice(1).join('=');
  if (!cookie) throw new Error('No session cookie came back');
}

const PORT = 9333;
const profile = resolve(process.env.TEMP || '/tmp', 'shoot-profile');
const chrome = spawn(chromePath, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, 'about:blank',
], { stdio: 'ignore' });

try {
  let target;
  for (let i = 0; i < 40 && !target; i++) {
    try {
      target = (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((t) => t.type === 'page');
    } catch { await new Promise((r) => setTimeout(r, 250)); }
  }
  if (!target) throw new Error('Chrome did not start');

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const pending = new Map();
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id && pending.has(m.id)) pending.get(m.id)(m);
  };
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const n = ++id;
      pending.set(n, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const run = async (expression) =>
    (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.value;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  mkdirSync(out, { recursive: true });
  if (cookie) {
    await send('Network.enable');
    await send('Network.setCookie', { name: '__Host-pf_session', value: cookie, url: base, path: '/', secure: true, httpOnly: true });
  }
  for (const [name, path, width, height, mobile] of dashboard ? dashShots : shots) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    // Twice: the first hit makes a cold dev server compile the page, and a
    // compile error can land in the picture.
    await send('Page.navigate', { url: base + path });
    await sleep(2500);
    await send('Page.navigate', { url: base + path });
    await sleep(2500);
    // Scroll through once so reveal-on-scroll content is in place, then tidy.
    await run(`(async () => {
      for (let y = 0; y < document.body.scrollHeight; y += 400) { scrollTo(0, y); await new Promise(r => setTimeout(r, 120)); }
      scrollTo(0, 0);
      document.querySelectorAll('astro-dev-toolbar').forEach(e => e.remove());
      // Full-page capture would repeat a sticky or fixed header mid-page.
      for (const e of document.querySelectorAll('header')) { const p = getComputedStyle(e).position; if (p === 'sticky' || p === 'fixed') e.style.position = 'absolute'; }
      for (const b of document.querySelectorAll('button')) {
        if (/allow analytics/i.test(b.textContent)) { let e = b; while (e.parentElement && getComputedStyle(e).position !== 'fixed') e = e.parentElement; e.style.display = 'none'; }
      }
    })()`);
    await sleep(600);
    const full = await run('Math.ceil(document.documentElement.scrollHeight)');
    const { data } = await send('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height: Math.min(full, 2800), scale: 1 },
    });
    writeFileSync(resolve(out, name + '.png'), Buffer.from(data, 'base64'));
    console.log('wrote', name, `${width}x${Math.min(full, 2800)}`);
  }
  ws.close();
} finally {
  chrome.kill();
}
