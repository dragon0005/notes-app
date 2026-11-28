// Guide panel tests: opens from its button, scrolls, and the New user tab works.
// Run: node guide.test.mjs [url]
import assert from 'node:assert/strict';
import path from 'node:path';
import { appUrl, launch, checker, sleep, openAppOffline, SHOTS } from './helpers.mjs';

const { url: URL, close } = await appUrl();
const b = await launch();
const { check, finish } = checker();

for (const [w, h] of [[1280, 800], [390, 760]]) {
  console.log(`--- ${w}px`);
  const p = await b.newPage(); await p.setViewport({ width: w, height: h });
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await openAppOffline(p, URL);

  await check('Guide button opens a floating panel that fits the screen', async () => {
    await p.click('#btn-guide');
    const r = await p.$eval('#dlg-guide', d => ({ open: d.open, bottom: d.getBoundingClientRect().bottom, right: d.getBoundingClientRect().right }));
    assert.ok(r.open, 'open'); assert.ok(r.bottom <= h && r.right <= w, JSON.stringify(r));
  });

  await check('Formatting tab scrolls with the mouse wheel', async () => {
    const box = await p.$eval('#guide-rows', e => { const r = e.getBoundingClientRect(); return { x: r.x + 40, y: r.y + 40, scrollable: e.scrollHeight > e.clientHeight }; });
    assert.ok(box.scrollable, 'content taller than panel');
    await p.mouse.move(box.x, box.y); await p.mouse.wheel({ deltaY: 300 }); await sleep(300);
    assert.ok(await p.$eval('#guide-rows', e => e.scrollTop) > 0, 'did not scroll');
    await p.screenshot({ path: path.join(SHOTS, `guide-${w}.png`) });
  });

  await check('New user setup tab opens, with links opening in a new tab', async () => {
    await p.click('[data-gtab=users]');
    const t = await p.evaluate(() => {
      const u = document.querySelector('#guide-users-text');
      return { shown: !document.querySelector('#guide-users').hidden, formatHidden: document.querySelector('#guide-format').hidden,
        text: u.textContent, links: u.querySelectorAll('a[target=_blank]').length };
    });
    assert.ok(t.shown && t.formatHidden, 'tab switch');
    assert.match(t.text, /Fine-grained/); assert.match(t.text, /Add a device/);
    assert.ok(t.links >= 3, `links: ${t.links}`);
  });

  await check('Guide button closes it again', async () => {
    await p.click('[data-gtab=format]');
    if (w < 760) await p.$eval('#btn-guide', e => e.click()); else await p.click('#btn-guide');
    assert.equal(await p.$eval('#dlg-guide', d => d.open), false);
  });

  await check('no page errors', async () => assert.deepEqual(errs, []));
  await p.close();
}
await b.close();
await close();
finish();
