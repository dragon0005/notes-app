// Folders: split sidebar (Recent / Folders), folder tree, drag and drop, folder picker,
// rename/delete, search — synced to a fake GitHub so the repo paths are checked too.
// Run: node folders.test.mjs [url]
import assert from 'node:assert/strict';
import path from 'node:path';
import { appUrl, launch, checker, sleep, SHOTS } from './helpers.mjs';
import { FakeRepo, connectDevice } from './fake-github.mjs';

const { url: URL, close } = await appUrl();
const b = await launch();
const { check, finish } = checker();
const TOKEN = 'github_pat_test_' + 'x'.repeat(60);

const note = (id, title, body, minutesAgo) => {
  const t = new Date(Date.parse('2026-11-28T12:00:00Z') - minutesAgo * 60000).toISOString();
  return `---\nid: ${id}\ntitle: ${JSON.stringify(title)}\ncreated: ${t}\nupdated: ${t}\ntags: []\n---\n\n${body}\n`;
};

for (const [w, h] of [[1280, 860], [390, 800]]) {
  console.log(`--- ${w}px`);
  const repo = new FakeRepo({ token: TOKEN });
  repo.seed({
    'README.md': '# Notes\n',
    'notes/a.md': note('a', 'Groceries', 'milk, eggs', 1),
    'notes/Work/Projects/b.md': note('b', 'Sprint plan', 'ship folders', 2),
    'notes/Work/c.md': note('c', 'Team notes', 'standup', 3),
    'notes/Recipes/d.md': note('d', 'Pasta', 'boil water', 4),
    'notes/e.md': note('e', 'Ideas', 'more apps', 5),
    'notes/Empty/.keep': '',
  });
  const ctx = await b.createBrowserContext();
  const p = await ctx.newPage(); await p.setViewport({ width: w, height: h });
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  const answers = []; // replies for prompt()/confirm(), in order
  p.on('dialog', d => (answers.length ? d.accept(answers.shift()) : d.dismiss()));
  await connectDevice(p, URL, repo);

  const tree = () => p.$$eval('#folder-tree > li', ls => ls.map(l => (l.classList.contains('tree-folder') ? '📁' : '') + l.querySelector('.tree-name')?.textContent));
  const folderSel = dir => `#folder-tree .tree-folder[data-dir="${dir}"]`;
  const local = id => p.evaluate(id => new Promise(res => { const r = indexedDB.open('notes-app'); r.onsuccess = () => { const g = r.result.transaction('notes').objectStore('notes').get(id); g.onsuccess = () => res(g.result); }; }), id);
  // Waits for a new commit since the last call (the app may already have synced by
  // itself, e.g. on window focus after a confirm dialog).
  let seen = repo.log().length;
  const syncNow = async () => {
    await p.$eval('#btn-sync', e => e.click()); // in the sidebar, hidden on phones while a note is open
    for (let i = 0; i < 100 && repo.log().length === seen; i++) await sleep(50);
    assert.ok(repo.log().length > seen, 'no commit was made');
    await sleep(100);
    seen = repo.log().length;
    await p.waitForFunction(() => document.querySelector('#status').textContent === 'Synced', { timeout: 10000 })
      .catch(async () => { throw new Error('status: ' + await p.$eval('#status', e => `${e.textContent} (${e.title})`)); });
    return repo.log()[0].message;
  };
  const dnd = (src, dst) => p.evaluate((s, d) => {
    const a = document.querySelector(s), z = document.querySelector(d);
    if (!a || !z) throw new Error('drag and drop: not found: ' + (!a ? s : d));
    const dt = new DataTransfer();
    const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    fire(a, 'dragstart'); fire(z, 'dragenter'); fire(z, 'dragover'); fire(z, 'drop'); fire(a, 'dragend');
  }, src, dst).then(() => sleep(300));
  // Tree rows are re-drawn after every sync, so find and click in one step.
  const tap = sel => p.waitForSelector(sel).then(() => p.$eval(sel, e => { e.scrollIntoView({ block: 'nearest' }); e.click(); }));
  const openFolder = async dir => {
    for (const d of dir.split('/').map((_, i, a) => a.slice(0, i + 1).join('/'))) {
      if (await p.$eval(folderSel(d), e => e.getAttribute('aria-expanded')) !== 'true') await tap(folderSel(d));
    }
  };
  const menu = async (dir, act) => {
    await p.$eval(`${folderSel(dir)} .tree-more`, e => e.click());
    await p.click(`#folder-menu [data-act=${act}]`);
    await sleep(150);
  };

  await check('sidebar shows Recent on top and Folders below, about half each', async () => {
    const recent = await p.$$eval('#note-list .note-item .note-name', l => l.map(x => x.textContent));
    assert.deepEqual(recent, ['Groceries', 'Sprint plan', 'Team notes', 'Pasta', 'Ideas']);
    assert.deepEqual(await tree(), ['📁Empty', '📁Recipes', '📁Work', 'Groceries', 'Ideas']);
    const [r, f] = await p.$$eval('.pane-recent, .pane-folders', ps => ps.map(x => x.getBoundingClientRect().height));
    assert.ok(Math.abs(r - f) < 30, `heights ${r} / ${f}`);
    const row = await p.$eval('#note-list .note-item[data-id="b"]', e => ({ tip: e.title, when: e.querySelector('.note-when').textContent, h: e.getBoundingClientRect().height }));
    assert.match(row.tip, /^Work › Projects · /, 'folder and full date in the tooltip');
    assert.ok(row.when.length > 0 && row.when.length <= 14, `short date: ${row.when}`);
    assert.ok(row.h <= 40, `one compact line, height ${row.h}`);
    assert.equal(await p.$$eval('#note-list .note-snippet, #note-list .note-date', l => l.length), 0, 'Recent shows no preview or details line');
  });

  await check('dragging the handle resizes the halves, and it is remembered', async () => {
    const s = await p.$eval('#splitter', e => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await p.mouse.move(s.x, s.y); await p.mouse.down(); await p.mouse.move(s.x, s.y + 120, { steps: 5 }); await p.mouse.up();
    const [r, f] = await p.$$eval('.pane-recent, .pane-folders', ps => ps.map(x => x.getBoundingClientRect().height));
    assert.ok(r > f + 150, `heights ${r} / ${f}`);
    const saved = Number(await p.evaluate(() => localStorage.getItem('notes-app:split')));
    assert.ok(saved > 0.55, `saved ${saved}`);
    await p.$eval('#splitter', e => e.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    assert.equal(await p.evaluate(() => localStorage.getItem('notes-app:split')), '0.5');
  });

  await check('folders open and close; notes inside open in the editor', async () => {
    await tap(folderSel('Work'));
    assert.deepEqual(await tree(), ['📁Empty', '📁Recipes', '📁Work', '📁Projects', 'Team notes', 'Groceries', 'Ideas']);
    await tap(folderSel('Work/Projects'));
    await tap('#folder-tree .tree-note[data-id="b"]');
    await p.waitForFunction(() => document.querySelector('#title').value === 'Sprint plan');
    assert.equal(await p.$eval('#folder-label', e => e.textContent), 'Work › Projects');
    await sleep(800);
    assert.equal((await local('b')).dirty, false, 'just opening a note must not change it');
    if (w < 760) await p.click('#btn-back');
    await tap(folderSel('Work'));
    assert.deepEqual(await tree(), ['📁Empty', '📁Recipes', '📁Work', 'Groceries', 'Ideas']);
  });

  await check('+ Folder creates nested folders, synced as .keep', async () => {
    answers.push('Archive/2025');
    await p.click('#btn-new-folder'); await sleep(150);
    assert.ok((await tree()).includes('📁Archive'));
    await syncNow();
    assert.equal(repo.text('notes/Archive/2025/.keep'), '');
  });

  await check('drag a note from Recent onto a folder', async () => {
    await dnd('#note-list .note-item[data-id="a"]', folderSel('Recipes'));
    assert.equal((await local('a')).dir, 'Recipes');
    const msg = await syncNow();
    assert.match(msg, /^Move "Groceries" to Recipes$/);
    assert.ok(repo.text('notes/Recipes/a.md') && repo.text('notes/a.md') === undefined);
    const recentTop = await p.$eval('#note-list .note-item .note-name', e => e.textContent);
    assert.equal(recentTop, 'Groceries', 'moving keeps its place in Recent (updated time unchanged)');
  });

  await check('drag a folder into another folder', async () => {
    await dnd(folderSel('Recipes'), folderSel('Archive'));
    await syncNow();
    const paths = repo.paths();
    assert.ok(paths.includes('notes/Archive/Recipes/a.md') && paths.includes('notes/Archive/Recipes/d.md'), paths.join(' '));
    assert.ok(!paths.some(x => x.startsWith('notes/Recipes/')));
    assert.equal((await local('d')).dir, 'Archive/Recipes');
  });

  await check('📁 folder picker moves a note, creating Work/Ideas', async () => {
    await tap('#folder-tree .tree-note[data-id="e"]');
    await p.waitForFunction(() => document.querySelector('#title').value === 'Ideas');
    await p.click('#btn-folder');
    const options = await p.$$eval('#folder-pick-list .pick', l => l.map(x => x.textContent));
    assert.ok(options[0].includes('No folder') && options.some(o => o.includes('Projects')), options.join(','));
    await p.type('#folder-new-form [name=path]', 'Work / Ideas');
    await p.click('#folder-new-form button[type=submit]');
    await sleep(200);
    assert.equal(await p.$eval('#dlg-folder', d => d.open), false);
    assert.equal(await p.$eval('#folder-label', e => e.textContent), 'Work › Ideas');
    await syncNow();
    assert.ok(repo.text('notes/Work/Ideas/e.md'));
    await p.screenshot({ path: path.join(SHOTS, `folders-editor-${w}.png`) });
    if (w < 760) await p.click('#btn-back');
  });

  await check('search filters both halves and opens matching folders', async () => {
    await p.type('#search', 'sprint');
    await sleep(100);
    assert.deepEqual(await p.$$eval('#note-list .note-item', l => l.map(x => x.dataset.id)), ['b']);
    const t = await p.$$eval('#folder-tree > li', ls => ls.map(l => l.querySelector('.tree-name').textContent));
    assert.deepEqual(t, ['Work', 'Projects', 'Sprint plan']);
    await p.$eval('#search', e => { e.value = ''; e.dispatchEvent(new Event('input')); });
  });

  await check('rename a folder moves everything inside, in one commit', async () => {
    answers.push('Office');
    await menu('Work', 'rename');
    const msg = await syncNow();
    assert.match(msg, /Move "/);
    const paths = repo.paths();
    assert.ok(paths.includes('notes/Office/c.md') && paths.includes('notes/Office/Projects/b.md') && paths.includes('notes/Office/Ideas/e.md'), paths.join(' '));
    assert.ok(!paths.some(x => x.startsWith('notes/Work/')));
    assert.ok((await tree()).includes('📁Office'));
  });

  await check('history follows a note across folder moves', async () => {
    await openFolder('Office/Projects');
    await tap('#folder-tree .tree-note[data-id="b"]');
    await p.waitForFunction(() => document.querySelector('#title').value === 'Sprint plan');
    await p.click('#btn-history');
    await p.waitForFunction(() => document.querySelectorAll('#history-items .note-item').length >= 2, { timeout: 10000 });
    const labels = await p.$$eval('#history-items .note-title', l => l.map(x => x.textContent));
    assert.ok(labels.some(l => /^Move "Sprint plan" to Office\/Projects/.test(l)) && labels.some(l => /Seed/.test(l)), labels.join(' | '));
    await p.click('#dlg-history [data-close]');
    if (w < 760) await p.click('#btn-back');
  });

  await check('delete a folder: its notes go to Trash and keep their folder', async () => {
    answers.push('');
    await menu('Office', 'delete');
    await syncNow();
    const paths = repo.paths();
    assert.ok(paths.includes('trash/Office/c.md') && paths.includes('trash/Office/Projects/b.md'), paths.join(' '));
    assert.ok(!paths.some(x => x.startsWith('notes/Office/')));
    assert.ok(!(await tree()).includes('📁Office'));
    await p.click('#sidebar .tabs [data-view=trash]');
    assert.ok(await p.$eval('#pane-folders', e => getComputedStyle(e).display === 'none'), 'folders hidden in Trash');
    const meta = await p.$eval('#note-list .note-item[data-id="c"] .note-date', e => e.textContent);
    assert.match(meta, /^Office · /);
    await p.click('#note-list .note-item[data-id="c"]');
    await p.click('#btn-restore');
    await syncNow();
    assert.ok(repo.text('notes/Office/c.md'), 'restored into its folder');
    await p.click('#sidebar .tabs [data-view=notes]');
    assert.ok((await tree()).includes('📁Office'));
  });

  await check('empty folders can be deleted without asking', async () => {
    await menu('Empty', 'delete');
    await syncNow();
    assert.equal(repo.text('notes/Empty/.keep'), undefined);
    assert.ok(!(await tree()).includes('📁Empty'));
  });

  await check('layout fits the screen', async () => {
    await p.screenshot({ path: path.join(SHOTS, `folders-${w}.png`) });
    assert.ok(!(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)), 'no sideways scrolling');
  });

  await check('no page errors', async () => assert.deepEqual(errs, []));
  await ctx.close();
}
await b.close();
await close();
finish();
