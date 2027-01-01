// End-to-end test in real Chromium:  node test/e2e.js   (needs Playwright)
// SHARD=1/3 runs every third test; shards use separate profiles and can run in parallel.
const { chromium } = require('playwright');
const http = require('http'), path = require('path'), fs = require('fs'), os = require('os'), assert = require('assert');
const src = path.resolve(__dirname, '..');
// Playwright cannot click the browser's permission prompt, so test a copy with site access already granted.
const ext = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-'));
fs.cpSync(src, ext, { recursive: true, filter: (f) => !/^(\.git|\.github|node_modules|dist|test|scripts)$/.test(path.relative(src, f)) });
const manifest = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json')));
manifest.host_permissions = manifest.optional_host_permissions;
delete manifest.optional_host_permissions;
fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest));
const words = (n) => 'lorem '.repeat(n);
const BODIES = {
  essay: '<nav>' + words(50) + '</nav><article>' + `<section><h2>x</h2><p>${words(100)}</p><p>${words(100)}</p></section>`.repeat(8) + '</article>',
  oldpage: `<form><table><tr><td>${(words(150) + '<br><br>').repeat(12)}</td></tr></table></form>`,
  brief: `<article><p>${words(300)}</p></article>`,
  links: `<ul>${`<li><a href="#">${words(15)}</a></li>`.repeat(200)}</ul>`,
  code: `<pre>${words(4000)}</pre>`,
};
const shots = process.env.SHOTS;
const [shard, shards] = (process.env.SHARD || '1/1').split('/').map(Number);
let testNo = 0;

(async () => {
  const hits = {};
  const server = http.createServer((q, r) => { hits[q.url] = (hits[q.url] || 0) + 1; r.setHeader('content-type', 'text/html');
    r.end(`<title>${decodeURIComponent(q.url.slice(1)) || 'home'}</title>${BODIES[q.url.split('/').pop()] || ''}`); }).listen(0);
  const port = server.address().port;
  const U = (host, title) => /\.(com|uk)$/.test(host) && host.length > 10 ? `https://${host}/${title}` : `http://${host}:${port}/${title}`;
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'tabs-')), {
    channel: 'chromium', viewport: { width: 1360, height: 760 }, acceptDownloads: true,
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--host-resolver-rules=MAP * 127.0.0.1', '--no-proxy-server'],
  });
  await ctx.route(/^https:/, (r) => r.fulfill({ contentType: 'text/html', body: `<title>${decodeURIComponent(new URL(r.request().url()).pathname.slice(1))}</title>` }));
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const base = sw.url().replace('background.js', '');
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !/_favicon|Failed to load/.test(m.text()) && errors.push(m.text()));
  await page.goto(base + 'organizer.html');

  const run = (fn, arg) => page.evaluate(fn, arg);
  // [[titles...], ...] per window, without the organizer; "*" = pinned, "(g)" = in group g
  const layout = () => run(async () => {
    const gs = new Map((await chrome.tabGroups.query({})).map((g) => [g.id, g.title]));
    return (await chrome.windows.getAll({ populate: true })).map((w) => w.tabs
      .filter((t) => !t.url.startsWith(location.origin))
      .map((t) => new URL(t.url).pathname.slice(1) + (t.pinned ? '*' : '') + (gs.has(t.groupId) ? `(${gs.get(t.groupId)})` : '')));
  });
  // Rebuilds the browser as the given windows; spec entries: [host, title, {pinned, group}]
  const setup = async (...specs) => {
    await run(async (wins) => {
      const me = await chrome.tabs.getCurrent();
      const old = (await chrome.tabs.query({})).filter((t) => t.id !== me.id).map((t) => t.id);
      await chrome.tabs.remove(old);
      await chrome.storage.local.clear();
      for (let i = 0; i < wins.length; i++) {
        let windowId = me.windowId, blank;
        if (i) { const w = await chrome.windows.create({ url: 'about:blank', focused: false }); windowId = w.id; blank = w.tabs[0].id; }
        const g = {};
        for (const [url, o = {}] of wins[i]) {
          const t = await chrome.tabs.create({ windowId, url, pinned: !!o.pinned, active: false });
          if (o.group) (g[o.group] ??= []).push(t.id);
        }
        if (blank) await chrome.tabs.remove(blank);
        for (const [title, tabIds] of Object.entries(g))
          await chrome.tabGroups.update(await chrome.tabs.group({ tabIds, createProperties: { windowId } }), { title, color: 'blue' });
      }
      for (;;) { // wait for loads
        if ((await chrome.tabs.query({ status: 'loading' })).length === 0) break;
        await new Promise((r) => setTimeout(r, 50));
      }
    }, specs.map((w) => w.map(([h, t, o]) => [U(h, t), o])));
    await page.evaluate(() => { location.hash = ''; });
    await page.waitForTimeout(400);
  };
  const settle = () => page.waitForTimeout(700);
  const row = (t) => page.locator('.tab', { has: page.locator('.name', { hasText: new RegExp(`^${t}$`) }) });
  const undo = async () => { await page.click('#toast button'); await settle(); };
  const eq = async (want, why) => assert.deepStrictEqual(await layout(), want, why);
  const test = async (name, fn) => { if (testNo++ % shards !== shard - 1) return; try { await fn(); console.log('ok   ' + name); } catch (e) { console.log('FAIL ' + name + '\n' + e.message); process.exitCode = 1; } };

  const A = 'a.com', B = 'b.com', D = 'docs.a.com';

  await test('select and move by number key, then undo', async () => {
    await setup([[A, 'a1'], [B, 'b1']], [[A, 'a2'], [B, 'b2']]);
    await row('a1').click(); await row('b1').click({ modifiers: ['Control'] });
    await page.keyboard.press('2'); await settle();
    await eq([[], ['a2', 'b2', 'a1', 'b1']]);
    await undo(); await eq([['a1', 'b1'], ['a2', 'b2']]);
  });
  await test('shift range + N moves to a new window, undo when source window closed', async () => {
    await setup([[A, 'x']], [[A, 'a1'], [A, 'a2'], [A, 'a3']]);
    await row('a1').click(); await row('a3').click({ modifiers: ['Shift'] });
    await page.keyboard.press('n'); await settle();
    await eq([['x'], ['a1', 'a2', 'a3']]);
    await undo(); await eq([['x'], ['a1', 'a2', 'a3']]);
  });
  await test('drag to a position in another window', async () => {
    await setup([[A, 'a1'], [B, 'b1']], [[A, 'a2'], [B, 'b2']]);
    await row('a1').dragTo(row('b2'), { targetPosition: { x: 40, y: 3 } }); await settle();
    await eq([['b1'], ['a2', 'a1', 'b2']]);
  });
  await test('drag several rightward within one window', async () => {
    await setup([[A, 'a'], [A, 'b'], [A, 'c'], [A, 'd'], [A, 'e']]);
    await row('a').click(); await row('b').click({ modifiers: ['Control'] });
    await row('a').dragTo(row('e'), { targetPosition: { x: 40, y: 3 } }); await settle();
    await eq([['c', 'd', 'a', 'b', 'e']]);
  });
  await test('drag to new-window zone', async () => {
    await setup([[A, 'a'], [A, 'b']]);
    await row('b').dragTo(page.locator('#new-window')); await settle();
    await eq([['a'], ['b']]);
  });
  await test('drag header merges windows; groups and pins survive; undo rebuilds', async () => {
    await setup([[A, 'a']], [[B, 'p', { pinned: true }], [B, 'g1', { group: 'G' }], [B, 'g2', { group: 'G' }], [B, 'z']]);
    await page.locator('.win .head h2').nth(1).dragTo(page.locator('.win').nth(0)); await settle();
    await eq([['p*', 'a', 'g1(G)', 'g2(G)', 'z']]);
    await undo(); await eq([['a'], ['p*', 'g1(G)', 'g2(G)', 'z']]);
  });
  await test('merge all', async () => {
    await setup([[A, 'a']], [[A, 'b']], [[A, 'c']]);
    await page.click('#merge-all'); await settle();
    await eq([['a', 'b', 'c']]);
    await undo(); await eq([['a'], ['b'], ['c']]);
  });
  await test('gather domain incl. subdomains, reuse its window, split subdomains when off', async () => {
    await setup([[A, 'a1'], [B, 'b1']], [[D, 'd1'], [B, 'b2']]);
    const g = (n) => page.locator('#domains li', { hasText: n }).locator('.gather').first();
    await g('a.com').click(); await settle();
    await eq([['b1'], ['b2'], ['a1', 'd1']]);
    await g('a.com').click(); await settle();
    await eq([['b1'], ['b2'], ['a1', 'd1']], 'second gather is a no-op');
    await g('b.com').click(); await settle();
    await eq([[], ['b2', 'b1'], ['a1', 'd1']]);
    await page.uncheck('#join'); await g('docs.a.com').click(); await settle();
    await eq([[], ['b2', 'b1'], ['a1'], ['d1']]);
  });
  await test('sort by domain and title; pinned and groups', async () => {
    await setup([[B, 'b2'], [A, 'a10'], [B, 'b1'], [A, 'a9']],
      [[B, 'pz', { pinned: true }], [A, 'pa', { pinned: true }], [B, 'z'], [A, 'g3', { group: 'G' }], [A, 'g1', { group: 'G' }], [A, 'g2', { group: 'G' }], [B, 'c'], [B, 'm']]);
    await page.selectOption('#sort-all', 'domain'); await settle();
    await eq([['a9', 'a10', 'b1', 'b2'], ['pz*', 'pa*', 'g1(G)', 'g2(G)', 'g3(G)', 'c', 'm', 'z']]);
    await undo();
    await eq([['b2', 'a10', 'b1', 'a9'], ['pz*', 'pa*', 'z', 'g3(G)', 'g1(G)', 'g2(G)', 'c', 'm']]);
    await page.locator('.win select').nth(1).selectOption('title'); await settle();
    await eq([['b2', 'a10', 'b1', 'a9'], ['pz*', 'pa*', 'c', 'g1(G)', 'g2(G)', 'g3(G)', 'm', 'z']]);
  });
  await test('filter + Enter selects matches', async () => {
    await setup([[A, 'cat'], [A, 'dog']], [[A, 'cat2']]);
    await page.keyboard.press('/'); await page.keyboard.type('cat'); await page.keyboard.press('Enter');
    await page.keyboard.press('n'); await settle();
    await page.fill('#search', '');
    await eq([['dog'], ['cat', 'cat2']]);
  });
  await test('close duplicates and reopen', async () => {
    await setup([[A, 'a'], [B, 'b']], [[A, 'a', { pinned: true }], [A, 'a']]);
    assert.deepStrictEqual(await page.locator('.win').evaluateAll((ws) => ws.map((w) =>
      [...w.querySelectorAll('.tab')].map((t) => (t.classList.contains('extra') ? '!' : '') + (t.querySelector('.dup')?.textContent || '')))),
    [['!duplicate', ''], ['keeping', '!duplicate']]);
    if (shots) { await page.mouse.move(700, 600); await page.screenshot({ path: shots + '/dupes.png' });
      await page.emulateMedia({ colorScheme: 'dark' }); await page.screenshot({ path: shots + '/dupes-dark.png' }); await page.emulateMedia({ colorScheme: 'light' }); }
    await page.click('#dedupe'); await settle();
    assert.strictEqual(await page.locator('.dup').count(), 0);
    await eq([['b'], ['a*']]);
    await undo(); await page.waitForTimeout(500);
    assert.strictEqual((await layout()).flat().length, 4);
  });
  await test('stash everything keeps pinned, restore brings back groups', async () => {
    await setup([[A, 'a'], [A, 'keep', { pinned: true }]], [[B, 'g1', { group: 'G' }], [B, 'g2', { group: 'G' }], [B, '%3Cb%3E%22x%22%26']]);
    await page.click('#stash-all'); await settle();
    await eq([['keep*']]);
    await page.click('#nav-stash'); await settle();
    assert.strictEqual(await page.locator('.stash').count(), 2);
    assert.strictEqual(await page.locator('.links a').filter({ hasText: '<b>"x"&' }).count(), 1);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#export-all')]);
    const exported = fs.readFileSync(await dl.path(), 'utf8');
    assert.match(exported, /^<!DOCTYPE NETSCAPE-Bookmark-file-1>/);
    if (shots) await page.screenshot({ path: shots + '/stash.png' });
    await page.locator('.stash', { hasText: 'g1' }).getByRole('button', { name: 'Restore' }).click(); await page.waitForTimeout(1200);
    await eq([['keep*'], ['g1(G)', 'g2(G)', '%3Cb%3E%22x%22%26']]);
    assert.strictEqual(await page.locator('.stash').count(), 1);
  });
  await test('export -> import round trip; bookmarklets skipped; delete undo', async () => {
    await setup([[A, 'a']]);
    await page.click('#nav-stash'); await settle();
    const file = await run(async () => {
      const lib = await import('./lib.js');
      const link = (title) => ({ url: 'http://a.com/' + title, title });
      return lib.toBookmarkHtml([lib.newStash('one', [link('1'), link('2')]), lib.newStash('two & <3', [link('3'), link('<b>"x"&'),
        { url: 'javascript:alert(1)', title: 'bad' }])]);
    });
    await page.setInputFiles('#import-file', { name: 'x.html', mimeType: 'text/html', buffer: Buffer.from(file) }); await settle();
    assert.strictEqual(await page.locator('.stash').count(), 2);
    assert.strictEqual(await page.locator('.links li').count(), 4);
    assert.strictEqual(await page.locator('.links a').filter({ hasText: '<b>"x"&' }).count(), 1);
    await page.locator('.stash').first().getByRole('button', { name: 'Delete' }).click(); await settle();
    assert.strictEqual(await page.locator('.stash').count(), 1);
    await undo(); assert.strictEqual(await page.locator('.stash').count(), 2);
  });
  await test('failed save closes nothing', async () => {
    await setup([[A, 'a'], [A, 'b']]);
    await run(() => { chrome.storage.local.set = () => Promise.reject(new Error('disk full')); });
    await page.click('#stash-all'); await settle();
    await eq([['a', 'b']]);
    assert.match(await page.textContent('#toast'), /disk full/);
    await page.reload(); await settle();
  });
  await test('stash command on the only window keeps the browser open', async () => {
    await setup([[A, 'a'], [A, 'b']]);
    await sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ title: 'a' });
      chrome.commands.onCommand.dispatch('stash', tab);
    });
    await settle(); await eq([[]]);
    assert.strictEqual(await page.locator('.links li').count(), 2);
  });
  await test('long reads guessed from URL and title; own groups and pins left alone; undo', async () => {
    const essay = 'essays/2024/05/why-the-council-of-nicaea-mattered';
    await setup([[A, 'x'], [A, essay]], [[B, 'paper.pdf'], [B, 'search/a-b-c-d-e'], [B, 'p.pdf', { pinned: true }], [B, 'mine.pdf', { group: 'Mine' }]]);
    assert.strictEqual(await page.locator('#reads .pick span').textContent(), '2');
    await page.click('#reads .gather'); await settle();
    await eq([['x', essay + '(Long reads)', 'paper.pdf(Long reads)'], ['p.pdf*', 'search/a-b-c-d-e', 'mine.pdf(Mine)']]);
    assert.ok(await page.isDisabled('#reads .gather'));
    await undo();
    await eq([['x', essay], ['p.pdf*', 'paper.pdf', 'search/a-b-c-d-e', 'mine.pdf(Mine)']]);
  });
  await test('long reads measured from page text; selection can be corrected; L adds to the group', async () => {
    await setup([[A, 'essay'], [A, 'brief'], [A, 'links']], [[B, 'oldpage'], [B, 'code'], [B, 'essays/2024/05/a-long-looking-slug/brief']]);
    await page.check('#read-pages'); await page.waitForTimeout(1200);
    assert.deepStrictEqual(await page.locator('.tab .note').allTextContents(), ['7 min', '8 min']);
    if (shots) await page.screenshot({ path: shots + '/reads.png' });
    await page.click('#reads .pick');
    assert.strictEqual(await page.locator('.tab.sel').count(), 2);
    await row('oldpage').click({ modifiers: ['Control'] });
    await page.keyboard.press('l'); await settle();
    const slug = 'essays/2024/05/a-long-looking-slug/brief';
    await eq([['essay(Long reads)', 'brief', 'links'], ['oldpage', 'code', slug]]);
    await page.click('#reads .gather'); await settle();
    await eq([['essay(Long reads)', 'oldpage(Long reads)', 'brief', 'links'], ['code', slug]]);
    await page.uncheck('#read-pages'); await settle();
    assert.strictEqual(await page.locator('.tab .note').count(), 0);
  });
  await test('tracking tags ignored in duplicates by default, real parameters are not', async () => {
    await setup([[A, 'a?id=1&utm_source=x&fbclid=2#s'], [A, 'a?id=1#s'], [A, 'a?id=2'], [A, 'a?id=1#t'], [A, 'a?id=1&ref=z#s']], [[B, 'b?gclid=1'], [B, 'b']]);
    assert.strictEqual(await page.textContent('#dedupe'), 'Close 2 duplicates');
    assert.strictEqual(await page.locator('.tab.extra').count(), 2);
    assert.strictEqual(await page.locator('.dup', { hasText: 'keeping' }).count(), 2);
    await page.uncheck('#ignore-tracking'); await settle();
    assert.ok(await page.isDisabled('#dedupe'));
    await page.check('#ignore-tracking'); await page.click('#dedupe'); await settle();
    assert.strictEqual((await layout()).flat().length, 5);
  });
  await test('refresh one tab from its row, and a selection with R', async () => {
    await setup([[A, 'r1'], [A, 'r2']], [[B, 'r3']]);
    const count = () => ['/r1', '/r2', '/r3'].map((u) => hits[u]);
    const before = await count();
    const since = async () => (await count()).map((n, i) => n - before[i]);
    await row('r1').hover(); await row('r1').locator('.reload').click(); await settle();
    assert.deepStrictEqual(await since(), [1, 0, 0]);
    assert.strictEqual(await page.locator('.tab.sel').count(), 0);
    await row('r2').click(); await row('r3').click({ modifiers: ['Control'] });
    await page.keyboard.press('r'); await settle();
    assert.deepStrictEqual(await since(), [1, 1, 1]);
    const [bar, note] = [await page.locator('#selection').boundingBox(), await page.locator('#toast').boundingBox()];
    assert.ok(note.y + note.height <= bar.y, 'notification must not cover the selection bar');
    assert.ok(bar.height < 60, 'selection bar fits on one line');
    if (shots) { await row('r2').hover(); await page.screenshot({ path: shots + '/refresh.png' }); }
  });
  await test('named groups: create, add by name, by button and by drop; undo', async () => {
    await setup([[A, 'a'], [A, 'b'], [A, 'c']], [[B, 'd'], [B, 'e'], [B, 'f']]);
    await row('d').click(); await row('e').click({ modifiers: ['Control'] });
    await page.keyboard.press('g'); await page.keyboard.type('Plan * 1'); await page.keyboard.press('Enter'); await settle();
    await eq([['a', 'b', 'c'], ['d(Plan * 1)', 'e(Plan * 1)', 'f']], 'created where the tabs were');
    await row('a').click(); await page.keyboard.press('g'); await page.keyboard.type('plan * 1'); await page.keyboard.press('Enter'); await settle();
    await eq([['b', 'c'], ['d(Plan * 1)', 'e(Plan * 1)', 'a(Plan * 1)', 'f']], 'same name joins');
    await undo(); await eq([['a', 'b', 'c'], ['d(Plan * 1)', 'e(Plan * 1)', 'f']]);
    await row('b').click(); await page.keyboard.press('g');
    if (shots) await page.screenshot({ path: shots + '/group.png' });
    await page.locator('#group-list button', { hasText: 'Plan' }).click(); await settle();
    await eq([['a', 'c'], ['d(Plan * 1)', 'e(Plan * 1)', 'b(Plan * 1)', 'f']]);
    await row('c').dragTo(page.locator('.group')); await settle();
    await eq([['a'], ['d(Plan * 1)', 'e(Plan * 1)', 'b(Plan * 1)', 'c(Plan * 1)', 'f']]);
    await page.locator('.group').click();
    assert.strictEqual(await page.locator('.tab.sel').count(), 4);
    await row('a').click(); await row('f').click({ modifiers: ['Control'] });
    await page.keyboard.press('g'); await page.keyboard.type('Two'); await page.click('#group-panel > button'); await settle();
    await eq([['a(Two)', 'f(Two)'], ['d(Plan * 1)', 'e(Plan * 1)', 'b(Plan * 1)', 'c(Plan * 1)']], 'spread-out tabs group in this window');
    await row('a').click(); await page.keyboard.press('g'); await page.keyboard.press('Escape');
    assert.ok(await page.isHidden('#group-panel')); assert.ok(await page.isVisible('#selection'));
  });
  await test('long titles do not widen the columns', async () => {
    const long = 'a-very-long-title-'.repeat(12);
    await setup([[A, long]], [[B, long]], [[A, long + '2']]);
    const [view, last] = [await page.locator('#columns').boundingBox(), await page.locator('.win').last().boundingBox()];
    assert.ok(last.x + last.width <= view.x + view.width, 'three windows fit without scrolling');
  });
  await test('120 tabs sort correctly', async () => {
    await setup(Array.from({ length: 120 }, (_, i) => [i % 2 ? A : B, 't' + ((i * 37) % 120)]));
    const ms = await run(async () => { const t = performance.now(); const m = await import('./lib.js');
      await m.sortWindow((await chrome.tabs.getCurrent()).windowId, 'title'); return performance.now() - t; });
    const got = (await layout())[0];
    assert.deepStrictEqual(got, Array.from({ length: 120 }, (_, i) => 't' + i));
    console.log(`     (${Math.round(ms)} ms)`);
  });

  if (shots && shard === 1) {
    await setup([['github.com', 'Pull requests'], ['learn.microsoft.com', 'about_Splatting - PowerShell'], ['mail.google.com', 'Inbox', { pinned: true }], ['github.com', 'Issues']],
      [['docs.google.com', 'Budget'], ['learn.microsoft.com', 'Get-ChildItem', { group: 'PS' }], ['learn.microsoft.com', 'about_Pipelines', { group: 'PS' }], ['github.com', 'Issues']],
      [['www.bbc.co.uk', 'History'], ['news.ycombinator.com', 'Hacker News']]);
    await row('Budget').click(); await row('History').click({ modifiers: ['Control'] });
    await page.screenshot({ path: shots + '/windows.png' });
    await page.emulateMedia({ colorScheme: 'dark' }); await page.screenshot({ path: shots + '/dark.png' });
  }
  assert.deepStrictEqual(errors, [], 'page errors');
  await ctx.close(); server.close();
})().catch((e) => { console.error(e); process.exit(1); });
