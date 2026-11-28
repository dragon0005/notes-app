// "Add a device" tests: two separate browser profiles act as two devices, with the
// GitHub API stubbed. Run: node device.test.mjs [url]
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { appUrl, launch, checker, sleep, SHOTS } from './helpers.mjs';

const JSQR = createRequire(import.meta.url).resolve('jsqr/dist/jsQR.js');
const { url: URL, close } = await appUrl();
const b = await launch();
const { check, finish } = checker();

const TOKEN = 'github_pat_' + 'A1b2C3d4'.repeat(10) + 'xy';

async function device(ctx, w, h) {
  const p = await ctx.newPage(); await p.setViewport({ width: w, height: h });
  p.errs = []; p.on('pageerror', e => p.errs.push(e.message));
  await p.setRequestInterception(true);
  p.on('request', r => {
    const u = r.url();
    if (!u.startsWith('https://api.github.com/')) return r.continue();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PATCH,PUT,DELETE' };
    if (r.method() === 'OPTIONS') return r.respond({ status: 204, headers: cors });
    if (r.method() === 'GET' && /\/repos\/me\/notes-data$/.test(u)) {
      const ok = r.headers().authorization?.includes(TOKEN);
      return r.respond({ status: ok ? 200 : 401, headers: cors, contentType: 'application/json', body: JSON.stringify(ok ? { private: true, default_branch: 'main' } : { message: 'Bad credentials' }) });
    }
    r.respond({ status: 503, headers: cors, contentType: 'application/json', body: '{"message":"stubbed"}' });
  });
  return p;
}
const visible = (p, sel) => p.$eval(sel, e => !e.hidden && e.offsetParent !== null).catch(() => false);
const fill = async (p, sel, v) => { await p.$eval(sel, e => { e.value = ''; }); await p.type(sel, v); };

for (const [w, h] of [[1280, 860], [390, 800]]) {
  console.log(`--- ${w}px`);
  const ctxA = await b.createBrowserContext(), ctxB = await b.createBrowserContext();
  const A = await device(ctxA, w, h), B = await device(ctxB, w, h);
  let link, code;

  await check('device A unlocks and shows Add a device next to Guide', async () => {
    await A.goto(URL, { waitUntil: 'networkidle0' });
    await A.evaluate(async t => {
      const { encryptSecret } = await import('./js/crypto.js');
      localStorage.setItem('notes-app:config', JSON.stringify({ owner: 'me', repo: 'notes-data', branch: 'main', secret: await encryptSecret(t, 'passA123') }));
    }, TOKEN);
    await A.reload({ waitUntil: 'networkidle0' });
    await A.type('#lock-form [name=pass]', 'passA123'); await A.click('#lock-form button[type=submit]');
    await A.waitForFunction(() => !document.querySelector('#screen-app').hidden, { timeout: 10000 });
    assert.ok(await visible(A, '#btn-add-device'), 'button visible');
    const [g, d] = await A.$$eval('#btn-guide, #btn-add-device', es => es.map(e => { const r = e.getBoundingClientRect(); return { top: r.top, left: r.left, right: r.right }; }));
    assert.ok(Math.abs(g.top - d.top) < 4 && d.left > g.right, `side by side: guide ${JSON.stringify(g)} device ${JSON.stringify(d)}`);
  });

  await check('dialog shows code, expiry and a QR that decodes to the link', async () => {
    await A.click('#btn-add-device');
    await A.waitForFunction(() => document.querySelector('#device-qr svg') && !document.querySelector('#btn-device-copy').disabled, { timeout: 10000 });
    code = await A.$eval('#device-code', e => e.textContent);
    assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    const exp = await A.$eval('#device-expiry', e => e.textContent);
    assert.match(exp, /30 min left/);
    await A.addScriptTag({ path: JSQR });
    link = await A.evaluate(async () => {
      const svg = new XMLSerializer().serializeToString(document.querySelector('#device-qr svg'));
      const img = new Image(); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); await img.decode();
      const c = document.createElement('canvas'); c.width = c.height = 600; const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, 600, 600); x.drawImage(img, 0, 0, 600, 600);
      return jsQR(x.getImageData(0, 0, 600, 600).data, 600, 600)?.data;
    });
    assert.ok(link && link.startsWith(URL + '#join='), `decoded: ${link}`);
    assert.ok(!link.includes(TOKEN) && !link.includes('notes-data'), 'token/repo not readable in link');
    await A.screenshot({ path: path.join(SHOTS, `device-${w}.png`) });
    if (w < 500) {
      const over = await A.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.querySelector('#dlg-device').scrollWidth > document.querySelector('#dlg-device').clientWidth);
      assert.ok(!over, 'no sideways overflow on phone');
    }
  });

  await check('Copy link copies the same link', async () => {
    await ctxA.overridePermissions(new globalThis.URL(URL).origin, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
    await A.click('#btn-device-copy');
    await A.waitForFunction(() => document.querySelector('#btn-device-copy').textContent.includes('Copied'));
    assert.equal(await A.evaluate(() => navigator.clipboard.readText()), link);
  });

  await check('device B: link opens the Join screen; wrong code is rejected', async () => {
    await B.goto(link, { waitUntil: 'networkidle0' });
    assert.ok(await visible(B, '#screen-join'), 'join screen');
    await fill(B, '#join-form [name=code]', 'AAAA-BBBB-CCCC');
    await fill(B, '#join-form [name=pass]', 'passB456'); await fill(B, '#join-form [name=pass2]', 'passB456');
    await B.click('#join-form button[type=submit]');
    await B.waitForFunction(() => !document.querySelector('#join-error').hidden, { timeout: 10000 });
    assert.match(await B.$eval('#join-error', e => e.textContent), /Wrong code/);
    assert.equal(await B.evaluate(() => localStorage.getItem('notes-app:config')), null);
  });

  await check('right code (typed lowercase, no dashes) connects; hash cleared', async () => {
    await fill(B, '#join-form [name=code]', code.replace(/-/g, '').toLowerCase());
    await B.click('#join-form button[type=submit]');
    await B.waitForFunction(() => !document.querySelector('#screen-app').hidden || (!document.querySelector('#join-error').hidden && document.querySelector('#join-form button[type=submit]').textContent === 'Connect'), { timeout: 10000 });
    assert.ok(await visible(B, '#screen-app'), 'app screen; error: ' + await B.$eval('#join-error', e => e.textContent));
    assert.equal(await B.evaluate(() => location.hash), '');
    const cfg = await B.evaluate(() => JSON.parse(localStorage.getItem('notes-app:config')));
    assert.equal(cfg.owner, 'me'); assert.equal(cfg.repo, 'notes-data'); assert.equal(cfg.branch, 'main');
  });

  await check('after reload B unlocks with just its own passphrase; same token', async () => {
    await B.reload({ waitUntil: 'networkidle0' });
    assert.ok(await visible(B, '#screen-lock'), 'lock screen');
    await B.type('#lock-form [name=pass]', 'passB456'); await B.click('#lock-form button[type=submit]');
    await B.waitForFunction(() => !document.querySelector('#screen-app').hidden, { timeout: 10000 });
    const t = await B.evaluate(async () => { const { decryptSecret } = await import('./js/crypto.js'); return decryptSecret(JSON.parse(localStorage.getItem('notes-app:config')).secret, 'passB456'); });
    assert.equal(t, TOKEN);
  });

  await check('expired link is rejected', async () => {
    const [old, oc] = await A.evaluate(async t => {
      const c = await import('./js/crypto.js'); const code = c.randomCode();
      return [await c.encryptInvite({ owner: 'me', repo: 'notes-data', branch: 'main', token: t, expires: Date.now() - 1000 }, code), code];
    }, TOKEN);
    const ctxC = await b.createBrowserContext(); const C = await device(ctxC, w, h);
    await C.goto(URL + '#join=' + old, { waitUntil: 'networkidle0' });
    await fill(C, '#join-form [name=code]', oc); await fill(C, '#join-form [name=pass]', 'passC789'); await fill(C, '#join-form [name=pass2]', 'passC789');
    await C.click('#join-form button[type=submit]');
    await C.waitForFunction(() => !document.querySelector('#join-error').hidden, { timeout: 10000 });
    assert.match(await C.$eval('#join-error', e => e.textContent), /expired/);
    assert.equal(await C.evaluate(() => localStorage.getItem('notes-app:config')), null);
    assert.deepEqual(C.errs, []);
    await ctxC.close();
  });

  await check('dialog clears the code when closed; New code makes a different one', async () => {
    await A.click('#btn-device-new');
    await A.waitForFunction(c => { const t = document.querySelector('#device-code').textContent; return t !== c && t.length === 14; }, {}, code);
    await A.click('#dlg-device [data-close]'); await sleep(100);
    assert.equal(await A.$eval('#device-code', e => e.textContent), '');
    assert.equal(await A.$eval('#device-qr', e => e.children.length), 0);
  });

  await check('no page errors', async () => { assert.deepEqual([...A.errs, ...B.errs], []); });
  await ctxA.close(); await ctxB.close();
}
await b.close();
await close();
finish();
