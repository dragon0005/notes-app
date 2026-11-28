// Shared helpers: a tiny static server for the app, a Chrome launcher and a check() runner.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SHOTS = path.join(ROOT, 'tests', 'screenshots');
export const sleep = ms => new Promise(r => setTimeout(r, ms));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

/** Serves the app folder on a free port. Returns { url, close }. */
export async function serve() {
  const srv = http.createServer((req, res) => {
    let f = path.join(ROOT, decodeURIComponent(req.url.split(/[?#]/)[0]));
    if (!f.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    if (f.endsWith(path.sep)) f = path.join(f, 'index.html');
    fs.readFile(f, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(data);
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { url: `http://localhost:${srv.address().port}/`, close: () => new Promise(r => srv.close(r)) };
}

/** The app URL to test: the first command-line argument (e.g. the live site), or a local server. */
export async function appUrl() {
  const arg = process.argv[2];
  if (arg) return { url: arg.endsWith('/') ? arg : arg + '/', close: async () => {} };
  return serve();
}

const CHROME = process.env.CHROME_PATH || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
}[process.platform] || '/usr/bin/google-chrome';

export function launch() {
  if (!fs.existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME}. Set CHROME_PATH.`);
  fs.mkdirSync(SHOTS, { recursive: true });
  return puppeteer.launch({ executablePath: CHROME, headless: true });
}

/** Runs named checks, prints ok/FAIL, and exits non-zero at the end if any failed. */
export function checker() {
  let failures = 0;
  const check = async (name, fn) => {
    try { await fn(); console.log('ok  ', name); }
    catch (e) { failures++; const at = (e.stack || '').split('\n').find(l => /\.test\.mjs:/.test(l)); console.log('FAIL', name, '\n     ', e.message.split('\n').slice(0, 30).join('\n      ') + (at ? '\n       ' + at.trim() : '')); }
  };
  const finish = () => { console.log(failures ? `${failures} FAILED` : 'ALL PASSED'); process.exitCode = failures ? 1 : 0; };
  return { check, finish };
}

/** Opens the app's main screen without connecting to GitHub (fresh local data). */
export async function openAppOffline(p, url) {
  await p.goto(url, { waitUntil: 'networkidle0' });
  await p.evaluate(() => { indexedDB.deleteDatabase('notes-app'); localStorage.clear(); });
  await p.reload({ waitUntil: 'networkidle0' });
  await p.evaluate(() => { document.querySelector('#screen-setup').hidden = true; document.querySelector('#screen-app').hidden = false; });
}
