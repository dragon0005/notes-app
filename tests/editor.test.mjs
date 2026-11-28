// Visual editor tests at laptop and phone widths: formatting buttons, list levels,
// checklists, Tab, saving, read-only Trash. Run: node editor.test.mjs [url]
import assert from 'node:assert/strict';
import path from 'node:path';
import { appUrl, launch, checker, sleep, openAppOffline, SHOTS } from './helpers.mjs';

const { url: URL, close } = await appUrl();
const b = await launch();
const { check, finish } = checker();

for (const [w, h] of [[1280, 860], [390, 800]]) {
  console.log(`--- ${w}px`);
  const p = await b.newPage(); await p.setViewport({ width: w, height: h });
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  await openAppOffline(p, URL);

  const md = async () => { // read the saved Markdown via Markdown mode, then go back to Visual
    await p.click('[data-mode=markdown]'); const v = await p.$eval('#body', e => e.value); await p.click('[data-mode=visual]'); return v; };
  const editorEnd = async () => { await p.focus('#rich .ProseMirror'); await p.keyboard.down('Meta'); await p.keyboard.press('ArrowDown'); await p.keyboard.up('Meta');
    await p.evaluate(() => { const s = getSelection(); const pm = document.querySelector('#rich .ProseMirror'); s.selectAllChildren(pm); s.collapseToEnd(); }); await sleep(60); };
  const selectLast = async n => { await p.keyboard.down('Shift'); for (let i = 0; i < n; i++) await p.keyboard.press('ArrowLeft'); await p.keyboard.up('Shift'); };
  const selectWord = async word => {
    await p.evaluate(w => {
      const pm = document.querySelector('#rich .ProseMirror');
      const it = document.createTreeWalker(pm, NodeFilter.SHOW_TEXT);
      for (let n; (n = it.nextNode());) { const i = n.data.indexOf(w); if (i >= 0) { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + w.length); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return; } }
      throw new Error('word not found: ' + w);
    }, word);
    await sleep(60);
  };
  const tb = id => p.click(`#toolbar .tb-${id}`);
  const tbVisible = async id => { // on phones the toolbar scrolls; bring the button into view first
    await p.$eval(`#toolbar .tb-${id}`, e => e.scrollIntoView({ inline: 'center', block: 'nearest' })); await tb(id); };

  await p.click('#btn-new');
  await p.waitForSelector('#editor:not([hidden]) #title', { visible: true });
  await p.type('#title', 'Rich test');
  await p.keyboard.press('Enter'); // jumps into the editor
  await p.keyboard.type('plain bold ital under gone mark');

  await check('bold/italic/underline/strike/highlight via selection + button', async () => {
    for (const [id, word] of [['bold', 'bold'], ['italic', 'ital'], ['underline', 'under'], ['strike', 'gone'], ['highlight', 'mark']]) {
      await selectWord(word); await tbVisible(id);
    }
    const m = await md();
    assert.match(m, /plain \*\*bold\*\*/); assert.match(m, /\*ital\*/); assert.match(m, /<u>under<\/u>/); assert.match(m, /~~gone~~/); assert.match(m, /<mark>mark<\/mark>/);
  });

  await check('button toggles formatting off again', async () => {
    await editorEnd(); await p.keyboard.press('Enter'); await p.keyboard.type('toggle');
    await selectWord('toggle'); await tbVisible('bold'); await selectWord('toggle'); await tbVisible('bold');
    const m = await md(); assert.doesNotMatch(m, /\*\*toggle\*\*/);
  });

  await check('bulleted list with Tab / Shift+Tab levels', async () => {
    await editorEnd(); await p.keyboard.press('Enter'); await tbVisible('bullet');
    await p.keyboard.type('one'); await p.keyboard.press('Enter'); await p.keyboard.type('two'); await p.keyboard.press('Tab');
    await p.keyboard.press('Enter'); await p.keyboard.type('three'); await p.keyboard.press('Tab');
    let m = await md(); assert.match(m, /^- one\n  - two\n    - three$/m, m);
    await editorEnd(); await p.keyboard.down('Shift'); await p.keyboard.press('Tab'); await p.keyboard.up('Shift');
    m = await md(); assert.match(m, /^- one\n  - two\n  - three$/m, m);
  });

  await check('numbered list + indent/outdent buttons', async () => {
    await editorEnd(); await p.keyboard.press('Enter'); await p.keyboard.press('Enter'); await p.keyboard.press('Enter');
    await p.keyboard.type('after'); await p.keyboard.press('Enter'); await tbVisible('ordered');
    await p.keyboard.type('first'); await p.keyboard.press('Enter'); await p.keyboard.type('second'); await tbVisible('indent');
    let m = await md(); assert.match(m, /^1\. first\n {3}1\. second$/m, m);
    await editorEnd(); await tbVisible('outdent');
    m = await md(); assert.match(m, /^1\. first\n2\. second$/m, m);
  });

  await check('checklist, nested item, click checkbox', async () => {
    await editorEnd(); await p.keyboard.press('Enter'); await p.keyboard.press('Enter'); await p.keyboard.press('Enter');
    await p.keyboard.type('tasks'); await p.keyboard.press('Enter'); await tbVisible('task');
    await p.keyboard.type('buy milk'); await p.keyboard.press('Enter'); await p.keyboard.type('sub task'); await p.keyboard.press('Tab');
    await p.click('#rich ul[data-type=taskList] > li > label input');
    const m = await md(); assert.match(m, /^- \[x\] buy milk\n {2}- \[ \] sub task$/m, m);
  });

  await check('Tab outside a list indents by two spaces and stays in the editor', async () => {
    await editorEnd(); await p.keyboard.press('Enter'); await p.keyboard.press('Enter'); await p.keyboard.press('Enter');
    await p.keyboard.press('Tab'); await p.keyboard.type('indented'); await p.keyboard.type(' mid'); await p.keyboard.press('Tab'); await p.keyboard.type('gap');
    assert.ok(await p.evaluate(() => !!document.activeElement.closest('#rich')), 'focus left the editor');
    const m = await md(); assert.match(m, /^\u00a0\u00a0indented mid\u00a0\u00a0gap$/m, JSON.stringify(m.slice(-60)));
  });

  await check('saved to IndexedDB as Markdown', async () => {
    await sleep(700);
    const body = await p.evaluate(() => new Promise(res => { const r = indexedDB.open('notes-app'); r.onsuccess = () => { const g = r.result.transaction('notes').objectStore('notes').getAll(); g.onsuccess = () => res(g.result[0]); }; }));
    assert.equal(body.title, 'Rich test'); assert.match(body.body, /\*\*bold\*\*/); assert.equal(body.dirty, true);
  });

  await check('existing Markdown note round-trips through Visual', async () => {
    const sample = '# Big\n\n## Medium\n\n**b** *i* <u>u</u> ~~s~~ <mark>m</mark> `code`\n\n> quote\n\n---\n\n- [ ] todo\n- [x] done\n\n1. one\n2. two\n\n| Item | Qty |\n| --- | --- |\n| Milk | 2 |\n\n[link](https://example.com)';
    await p.click('[data-mode=markdown]');
    await p.$eval('#body', (e, v) => { e.value = v; e.dispatchEvent(new Event('input')); }, sample);
    await p.click('[data-mode=visual]');
    const tags = await p.$eval('#rich .ProseMirror', e => ['h1', 'h2', 'strong', 'em', 'u', 's', 'mark', 'code', 'blockquote', 'hr', 'ul[data-type=taskList]', 'ol', 'table', 'a'].filter(s => !e.querySelector(s)));
    assert.deepEqual(tags, [], 'missing in visual: ' + tags);
    const h1Line = await p.$eval('#rich .ProseMirror h1', e => { const c = getComputedStyle(e); return [c.borderBottomStyle, c.textDecorationLine]; });
    assert.deepEqual(h1Line, ['none', 'none'], 'H1 must not be underlined');
    const weights = await p.$$eval('#rich .ProseMirror h1, #rich .ProseMirror h2', l => l.map(e => getComputedStyle(e).fontWeight));
    assert.deepEqual(weights, ['400', '400'], 'headings must not be bold');
    await p.screenshot({ path: path.join(SHOTS, `editor-${w}.png`) });
    // no edit made in Visual → stored text unchanged
    const m = await md(); assert.equal(m, sample);
  });

  await check('trash note is read-only, toolbar disabled', async () => {
    await p.click('#btn-trash'); await sleep(300);
    if (w < 760) { /* editor closed back to list on phones */ }
    await p.click('#sidebar .tabs [data-view=trash]'); await p.click('#note-list .note-item');
    const r = await p.evaluate(() => ({ editable: document.querySelector('#rich .ProseMirror').getAttribute('contenteditable'), enabled: [...document.querySelectorAll('#toolbar .tb')].filter(b => !b.disabled).length }));
    assert.equal(r.editable, 'false'); assert.equal(r.enabled, 0);
  });

  if (w < 760) await check('phone: toolbar is one sideways-scrolling row', async () => {
    await p.click('#btn-restore'); await sleep(100); await p.click('#sidebar .tabs [data-view=notes]'); await p.click('#note-list .note-item');
    const r = await p.$eval('#toolbar', e => ({ scroll: e.scrollWidth > e.clientWidth, h: e.getBoundingClientRect().height, pageScroll: document.documentElement.scrollWidth > innerWidth }));
    assert.ok(r.scroll, 'toolbar should scroll'); assert.ok(r.h < 50, 'single row, height ' + r.h); assert.ok(!r.pageScroll, 'page must not scroll sideways');
    await p.screenshot({ path: path.join(SHOTS, 'editor-phone-toolbar.png') });
  });

  await check('Tab in the title jumps to the note text; Shift+Tab goes back', async () => {
    await p.$eval('#btn-back', e => e.click()); // phones: back to the list (no-op on wide screens)
    await p.click('#sidebar .tabs [data-view=notes]');
    await p.click('#btn-new'); await sleep(300);
    await p.type('#title', 'Tab test');
    await p.keyboard.press('Tab');
    assert.ok(await p.evaluate(() => !!document.activeElement.closest('#rich')), 'focus should be in the note text');
    await p.keyboard.type('typed after tab');
    assert.equal(await p.$eval('#tags', e => e.value), '', 'nothing typed into tags');
    assert.match(await md(), /^typed after tab$/m);
    await p.focus('#rich .ProseMirror'); // md() clicked the mode buttons; put the cursor back in the note
    await p.keyboard.down('Shift'); await p.keyboard.press('Tab'); await p.keyboard.up('Shift');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'title');
  });

  await check('same in Markdown mode', async () => {
    await p.click('[data-mode=markdown]');
    await p.focus('#title');
    await p.keyboard.press('Tab');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'body');
    await p.keyboard.down('Shift'); await p.keyboard.press('Tab'); await p.keyboard.up('Shift');
    assert.equal(await p.evaluate(() => document.activeElement.id), 'title');
    await p.click('[data-mode=visual]');
  });

  await check('no page errors', async () => assert.deepEqual(errs, []));
  await p.close();
}

// Saving a note twice gives identical Markdown (no drift on every edit).
{
  const p = await b.newPage();
  await p.goto(URL, { waitUntil: 'networkidle0' });
  await check('Markdown output is stable when saved twice', async () => {
    const out = await p.evaluate(() => [
      '# Big\n\n## Medium\n\n**b** *i* <u>u</u> ~~s~~ <mark>m</mark> `code`\n\n> quote\n\n---\n\n- [ ] todo\n  - [x] nested done\n- [x] done\n\n1. one\n   1. sub\n2. two\n\n- a\n  - b\n    - c\n\n| Item | Qty |\n| --- | --- |\n| Milk | 2 |\n\n[link](https://example.com)\n\n```\ncode block\n```',
      '* star bullets\n* two\n\n__bold__ _ital_\n\nline one\nline two',
    ].map(s => {
      const el = document.createElement('div'); document.body.append(el);
      const ed = window.NotesEditor.create(el, {});
      ed.commands.setContent(s); const a = ed.storage.markdown.getMarkdown();
      ed.commands.setContent(a); const b2 = ed.storage.markdown.getMarkdown();
      ed.destroy(); el.remove();
      return a === b2 ? null : { a, b2 };
    }));
    assert.deepEqual(out, [null, null]);
  });
  await p.close();
}

await b.close();
await close();
finish();
