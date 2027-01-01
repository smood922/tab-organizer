// Regenerates the store images from the real extension:  node store/screenshots.js
// The sites are invented (.example), so no real browsing or third-party logo appears.
const { chromium } = require('playwright');
const http = require('http'), path = require('path'), fs = require('fs'), os = require('os');
const src = path.resolve(__dirname, '..');
const ext = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-'));
for (const f of ['manifest.json', 'background.js', 'lib.js', 'reading.js', 'organizer.html', 'organizer.css', 'organizer.js', 'icons'])
  fs.cpSync(path.join(src, f), path.join(ext, f), { recursive: true });
// Site access is granted up front, because the browser's permission prompt cannot be clicked from here.
const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json')));
manifest.host_permissions = manifest.optional_host_permissions;
delete manifest.optional_host_permissions;
fs.writeFileSync(path.join(ext, 'manifest.json'), JSON.stringify(manifest));

const COLORS = { 'harborhistory.example': '#8a4b2a', 'trailnotes.example': '#3c7a3f', 'scriptshelf.example': '#2f5fb3', 'kitchenledger.example': '#c2572b',
  'skywatch.example': '#4b3f92', 'oakstreetlibrary.example': '#9a2f4f', 'daybook.example': '#1f7f8c', 'partsbin.example': '#6b6f76' };
// name: [host, title, words of text]
const P = {
  siege: ['harborhistory.example', 'The Siege of Malta, 1565: A Day-by-Day Account', 4100],
  ships: ['harborhistory.example', 'How Medieval Shipwrights Worked Without Plans', 2500],
  maps: ['archive.harborhistory.example', 'Harbor Maps, 1600 to 1750', 200],
  trail: ['trailnotes.example', 'Three-Day Loop: North Ridge', 700],
  gear: ['trailnotes.example', 'Packing List for Shoulder Season', 500],
  water: ['trailnotes.example', 'Water Sources, Updated Weekly', 250],
  splat: ['docs.scriptshelf.example', 'Splatting Parameters in PowerShell', 900],
  pipe: ['docs.scriptshelf.example', 'Pipeline Basics', 800],
  modules: ['scriptshelf.example', 'Writing Your First Module', 1000],
  forum: ['forum.scriptshelf.example', 'Remove-Item skips hidden files?', 300],
  bread: ['kitchenledger.example', 'Overnight Sourdough', 600],
  soup: ['kitchenledger.example', 'White Bean Soup', 400],
  comet: ['skywatch.example', 'What Comets Tell Us About the Early Solar System', 3300],
  moon: ['skywatch.example', 'Moon Phases This Month', 120],
  holds: ['oakstreetlibrary.example', 'Your Holds', 90],
  hours: ['oakstreetlibrary.example', 'Branch Hours', 90],
  cal: ['daybook.example', 'Calendar', 60],
  mail: ['mail.daybook.example', 'Inbox', 60],
  shelf: ['partsbin.example', 'Shelf Brackets, 10 inch', 150],
};

(async () => {
  const byPath = Object.fromEntries(Object.entries(P).map(([k, v]) => ['/' + k, v]));
  const server = http.createServer((q, r) => {
    const page = byPath[q.url.split('?')[0]];
    if (!page) { r.writeHead(404); r.end(); return; }
    const site = page[0].split('.').slice(-2).join('.');
    const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${COLORS[site]}"/><text x="16" y="23" font-family="sans-serif" font-size="20" font-weight="700" text-anchor="middle" fill="#fff">${site[0].toUpperCase()}</text></svg>`;
    r.setHeader('content-type', 'text/html; charset=utf-8');
    r.end(`<title>${page[1]}</title><link rel="icon" href="data:image/svg+xml,${encodeURIComponent(icon)}"><article>${`<p>${'word '.repeat(50)}</p>`.repeat(Math.ceil(page[2] / 50))}</article>`);
  }).listen(0);
  const url = (k) => `http://${P[k.split('?')[0]][0]}:${server.address().port}/${k}`;
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'shots-')), {
    channel: 'chromium', viewport: { width: 1280, height: 704 }, colorScheme: 'light',
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--host-resolver-rules=MAP * 127.0.0.1', '--no-proxy-server'],
  });
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const page = await ctx.newPage();
  await page.goto(sw.url().replace('background.js', 'organizer.html'));
  const wait = (ms) => page.waitForTimeout(ms);

  // Rebuilds the windows. Entries: 'name', or ['name', { pinned, group: 'Title:color' }]
  const setup = async (...wins) => {
    await page.evaluate(async (wins) => {
      const me = await chrome.tabs.getCurrent();
      await chrome.tabs.remove((await chrome.tabs.query({})).filter((t) => t.id !== me.id).map((t) => t.id));
      for (let i = 0; i < wins.length; i++) {
        let windowId = me.windowId, blank;
        if (i) { const w = await chrome.windows.create({ url: 'about:blank', focused: false }); windowId = w.id; blank = w.tabs[0].id; }
        const groups = {};
        for (const [u, o] of wins[i]) {
          const t = await chrome.tabs.create({ windowId, url: u, pinned: !!o.pinned, active: false });
          if (o.group) (groups[o.group] ??= []).push(t.id);
        }
        if (blank) await chrome.tabs.remove(blank);
        for (const [g, tabIds] of Object.entries(groups)) {
          const [title, color] = g.split(':');
          await chrome.tabGroups.update(await chrome.tabs.group({ tabIds, createProperties: { windowId } }), { title, color });
        }
      }
      while ((await chrome.tabs.query({ status: 'loading' })).length) await new Promise((r) => setTimeout(r, 50));
    }, wins.map((w) => w.map((e) => (Array.isArray(e) ? [url(e[0]), e[1]] : [url(e), {}]))));
    await wait(900);
  };
  const row = (title) => page.locator('.tab', { hasText: title }).first();
  const shots = [];
  const shoot = async (file, caption, dark) => {
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    await page.evaluate(() => { document.getElementById('toast').hidden = true; });
    await page.mouse.move(1270, 690);
    shots.push({ file, caption, png: (await page.screenshot()).toString('base64') });
  };
  const ctrl = { modifiers: ['Control'] };
  const hike = { group: 'Hiking trip:green' }, ps = { group: 'PowerShell:blue' };

  await setup([['mail', { pinned: true }], ['cal', { pinned: true }], 'siege', 'bread', 'moon', 'forum', 'shelf'],
    [['trail', hike], ['gear', hike], ['water', hike], 'comet', 'soup', 'holds'], [['splat', ps], ['pipe', ps], ['modules', ps], 'ships', 'hours', 'maps']);
  await row('The Siege of Malta').click(); await row('Shipwrights').click(ctrl); await row('Harbor Maps').click(ctrl);
  await shoot('1-windows', 'Every window on one page. Select tabs and move them in a keystroke.');

  await page.keyboard.press('g'); await page.keyboard.type('Naval history');
  await shoot('2-groups', 'Send selected tabs to a named group, new or existing.');
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape');

  await setup(['siege', 'trail?utm_source=newsletter', 'bread', 'holds', 'forum'], [['trail', { pinned: true }], 'gear', 'siege', 'comet', 'soup'], ['bread', 'splat', 'pipe', 'forum', 'moon']);
  await shoot('3-duplicates', 'See duplicate tabs across windows, and close them in one click.');

  await page.evaluate(async (sets) => {
    const lib = await import('./lib.js');
    for (const [name, hoursAgo, items] of sets) await lib.putStash({ ...lib.newStash(name, items), created: new Date(2027, 0, 5, 16, 20).getTime() - hoursAgo * 36e5 });
  }, [['Hiking trip', 0, ['trail', 'gear', 'water']], ['PowerShell reference', 27, ['splat', 'pipe', 'modules', 'forum']], ['Naval history', 74, ['siege', 'ships', 'maps']]]
    .map(([n, h, ks]) => [n, h, ks.map((k) => ({ url: url(k), title: P[k][1] }))]));
  await page.click('#nav-stash'); await wait(600);
  await shoot('4-stash', 'Stash tabs as a list of links. Restore them later, or export as HTML.');
  await page.click('#nav-windows');

  await setup(['siege', 'moon', 'bread', 'modules', 'holds'], ['ships', 'trail', 'forum', 'soup'], ['comet', 'splat', 'hours', 'shelf']);
  await page.check('#read-pages'); await wait(1200);
  await page.click('#reads .pick');
  await shoot('5-long-reads', 'Find the longer reads and group them. Light and dark themes.', true);

  const icon = fs.readFileSync(path.join(src, 'icons/128.png')).toString('base64');
  const out = await ctx.newPage();
  const font = 'font-family:system-ui,"Segoe UI",sans-serif';
  const save = async (file, width, height, html) => {
    await out.setViewportSize({ width, height });
    await out.setContent(`<style>*{margin:0;box-sizing:border-box}body{width:${width}px;height:${height}px;overflow:hidden;${font}}</style>${html}`, { waitUntil: 'load' });
    await out.screenshot({ path: path.join(__dirname, `${file}.png`) });
  };
  for (const s of shots) await save(s.file, 1280, 800,
    `<div style="height:96px;background:#0b6e63;color:#fff;display:flex;align-items:center;padding:0 36px;font-size:30px;font-weight:600">${s.caption}</div><img style="display:block" src="data:image/png;base64,${s.png}">`);
  await save('promo-440x280', 440, 280, `<div style="height:100%;background:#0b6e63;color:#fff;display:flex;flex-direction:column;justify-content:center;padding:0 40px">
    <img width="72" height="72" style="border:3px solid #fff;border-radius:18px" src="data:image/png;base64,${icon}"><div style="font-size:38px;font-weight:700;margin-top:18px">Tab Organizer</div><div style="font-size:19px;margin-top:4px">Sort, group and stash your tabs</div></div>`);
  await ctx.close(); server.close();
})().catch((e) => { console.error(e); process.exit(1); });
