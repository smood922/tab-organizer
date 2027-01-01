// Tab operations shared by the service worker and the organizer page.

export const ORGANIZER = chrome.runtime.getURL('organizer.html');
export const NO_GROUP = -1;

export const urlOf = (tab) => tab.url || tab.pendingUrl || '';
export const isOrganizer = (tab) => urlOf(tab).startsWith(ORGANIZER);
const isBlank = (url) => /^(about:blank|(chrome|edge):\/\/(newtab|new-tab-page)\b)/.test(url);

// ---------------------------------------------------------------- domains

// A practical subset of the Public Suffix List: enough to keep bbc.co.uk apart
// from other .co.uk sites, and one user's github.io apart from another's.
const SECOND_LEVEL = new Set(['ac', 'co', 'com', 'edu', 'gov', 'govt', 'ltd', 'me', 'mil', 'net', 'nhs', 'or', 'org', 'sch']);
const SHARED_HOSTS = new Set(['github.io', 'gitlab.io', 'pages.dev', 'workers.dev', 'web.app', 'netlify.app',
  'vercel.app', 'azurewebsites.net', 'herokuapp.com', 'blogspot.com']);

export function siteOf(url, joinSubdomains = true) {
  let u;
  try { u = new URL(url); } catch { return 'Other'; }
  if (u.protocol === 'file:') return 'Local files';
  if (!/^https?:$/.test(u.protocol)) return 'Browser pages';
  const host = u.hostname.replace(/^www\./, '');
  if (!joinSubdomains || /^[\d.]+$/.test(host) || host.startsWith('[')) return host;
  const parts = host.split('.');
  const lastTwo = parts.slice(-2).join('.');
  const wide = SHARED_HOSTS.has(lastTwo) || (parts.at(-1).length === 2 && SECOND_LEVEL.has(parts.at(-2)));
  return parts.slice(wide ? -3 : -2).join('.');
}

// ---------------------------------------------------------------- reading

export async function getWindows() {
  return chrome.windows.getAll({ populate: true, windowTypes: ['normal'] });
}

export async function openOrganizer(hash = '') {
  const existing = (await chrome.tabs.query({})).find(isOrganizer);
  if (!existing) return chrome.tabs.create({ url: ORGANIZER + hash });
  await chrome.tabs.update(existing.id, hash ? { active: true, url: ORGANIZER + hash } : { active: true });
  await chrome.windows.update(existing.windowId, { focused: true });
  return existing;
}

// ---------------------------------------------------------------- moving

// Calls fn with the id of a new window, then drops the placeholder tab it opened with.
async function withNewWindow(fn) {
  const win = await chrome.windows.create({ url: 'about:blank', focused: false });
  const placeholder = win.tabs[0].id;
  try { await fn(win.id); } finally {
    // If nothing arrived, this closes the empty window as well.
    await chrome.tabs.remove(placeholder).catch(() => {});
  }
  return win.id;
}

// Moves tabs to a window (null = a new one), before tab `beforeId` or at the end.
// Tab groups that are moved whole stay groups, and pinned tabs stay pinned.
export async function moveTabs(ids, windowId, beforeId = null) {
  if (!ids.length) return windowId;
  if (windowId === null) return withNewWindow((id) => moveTabs(ids, id));

  const all = (await getWindows()).flatMap((w) => w.tabs);
  const byId = new Map(all.map((t) => [t.id, t]));
  const moving = new Set(ids.filter((id) => byId.has(id)));
  const target = all.filter((t) => t.windowId === windowId);

  const units = [];
  const seen = new Set();
  for (const id of moving) {
    const g = byId.get(id).groupId;
    const members = g === NO_GROUP ? [] : all.filter((t) => t.groupId === g);
    if (members.length && members.every((t) => moving.has(t.id))) {
      if (!seen.has(g)) units.push({ groupId: g, size: members.length });
      seen.add(g);
    } else units.push({ tabId: id, size: 1 });
  }
  const place = (u, index) => u.groupId !== undefined
    ? chrome.tabGroups.move(u.groupId, { windowId, index })
    : chrome.tabs.move(u.tabId, { windowId, index });

  const from = target.findIndex((t) => t.id === beforeId);
  const anchor = from < 0 ? null : target.slice(from).find((t) => !moving.has(t.id));

  // Everything goes to the end first. From there each unit only ever moves left,
  // so placing them in sequence cannot disturb the ones already placed.
  for (const u of units) await place(u, -1);
  for (const id of moving) {
    const t = byId.get(id);
    if (t.pinned && t.windowId !== windowId) await chrome.tabs.update(id, { pinned: true });
  }
  if (anchor) {
    let { index } = await chrome.tabs.get(anchor.id);
    for (const u of units) { await place(u, index); index += u.size; }
  }
  return windowId;
}

export async function mergeWindows(sourceIds, targetId) {
  const sources = (await getWindows()).filter((w) => sourceIds.includes(w.id) && w.id !== targetId);
  await moveTabs(sources.flatMap((w) => w.tabs.map((t) => t.id)), targetId);
  return sources.length;
}

// Puts every tab of a site in one window. A window that already holds nothing
// but that site is reused. Returns how many tabs moved.
export async function gatherSite(site, joinSubdomains = true, focus = true) {
  const windows = await getWindows();
  const matches = (t) => !isOrganizer(t) && siteOf(urlOf(t), joinSubdomains) === site;
  const home = windows.filter((w) => w.tabs.every(matches)).sort((a, b) => b.tabs.length - a.tabs.length)[0];
  const ids = windows.filter((w) => w !== home).flatMap((w) => w.tabs.filter(matches).map((t) => t.id));
  const id = ids.length ? await moveTabs(ids, home?.id ?? null) : home?.id;
  if (focus && id) await chrome.windows.update(id, { focused: true });
  return ids.length;
}

const COLORS = ['blue', 'purple', 'orange', 'cyan', 'pink', 'yellow', 'red', 'green', 'grey'];

// Adds tabs to a tab group, given its id or its name (ignoring case). A name that
// matches no group creates one in `windowId`. Returns the group.
export async function groupTabs(tabIds, idOrName, windowId, color) {
  const all = await chrome.tabGroups.query({});
  const same = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0;
  const existing = all.find((g) => (typeof idOrName === 'number' ? g.id === idOrName : same(g.title || '', idOrName)));
  if (existing) {
    await chrome.tabs.group({ groupId: existing.id, tabIds });
    return existing;
  }
  if (typeof idOrName === 'number') throw new Error('that group no longer exists');
  color ??= COLORS.find((c) => !all.some((g) => g.color === c)) || COLORS[all.length % COLORS.length];
  return chrome.tabGroups.get(await regroup(tabIds, windowId, { title: idOrName, color }));
}

// ---------------------------------------------------------------- sorting

const text = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const SORTS = {
  domain: (a, b) => text(siteOf(urlOf(a)), siteOf(urlOf(b))) || text(siteOf(urlOf(a), false), siteOf(urlOf(b), false))
    || text(a.title || '', b.title || ''),
  title: (a, b) => text(a.title || '', b.title || ''),
  recent: (a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0),
};

// Pinned tabs stay where they are. A tab group is sorted inside, then moves as one
// block, ordered by its first tab.
export async function sortWindow(windowId, by) {
  const cmp = SORTS[by];
  const tabs = await chrome.tabs.query({ windowId });
  const pinned = tabs.filter((t) => t.pinned).length;
  const loose = tabs.slice(pinned);

  const blocks = new Map();
  for (const t of loose) {
    const key = t.groupId === NO_GROUP ? `t${t.id}` : `g${t.groupId}`;
    if (!blocks.has(key)) blocks.set(key, []);
    blocks.get(key).push(t);
  }
  const groups = [...blocks.values()].filter((b) => b[0].groupId !== NO_GROUP);

  for (const block of groups) {
    const start = block[0].index;
    const { groupId } = block[0];
    block.sort(cmp);
    if (block.length < 2) continue;
    await chrome.tabs.move(block.map((t) => t.id), { index: start });
    // A tab placed at the group's edge can fall out of it; put any such tab back.
    const now = await chrome.tabs.query({ windowId });
    const lost = now.filter((t) => t.groupId !== groupId && block.some((b) => b.id === t.id)).map((t) => t.id);
    if (lost.length) {
      await chrome.tabs.group({ groupId, tabIds: lost });
      await chrome.tabs.move(block.map((t) => t.id), { index: start });
    }
  }

  const order = [...blocks.values()].sort((a, b) => cmp(a[0], b[0]));
  if (!groups.length) {
    if (order.length) await chrome.tabs.move(order.map((b) => b[0].id), { index: pinned });
    return;
  }
  let index = pinned;
  for (const block of order) {
    const { groupId, id } = block[0];
    if (groupId === NO_GROUP) await chrome.tabs.move(id, { index });
    else await chrome.tabGroups.move(groupId, { index });
    index += block.length;
  }
}

// ---------------------------------------------------------------- undo

export async function snapshot() {
  const groups = new Map((await chrome.tabGroups.query({})).map((g) => [g.id, g]));
  return { windows: await getWindows(), groups };
}

const signature = (tabs) => tabs.map((t) => `${t.id}/${t.groupId}/${t.pinned}`).join();

// Puts every tab that still exists back in its window, position and group.
export async function restoreLayout({ windows, groups }) {
  for (const old of windows) {
    const live = await getWindows();
    const alive = new Set(live.flatMap((w) => w.tabs.map((t) => t.id)));
    const tabs = old.tabs.filter((t) => alive.has(t.id));
    if (!tabs.length) continue;
    const ids = tabs.map((t) => t.id);
    const current = live.find((w) => w.id === old.id);
    if (current && signature(current.tabs) === signature(old.tabs)) continue;

    const put = async (windowId) => {
      await chrome.tabs.ungroup(ids);
      await chrome.tabs.move(ids, { windowId, index: -1 });
      for (const t of tabs) await chrome.tabs.update(t.id, { pinned: t.pinned });
    };
    let windowId = old.id;
    if (current) await put(windowId); else windowId = await withNewWindow(put);
    await chrome.tabs.move(ids, { index: 0 });
    for (const g of new Set(tabs.map((t) => t.groupId))) {
      if (g === NO_GROUP) continue;
      await regroup(tabs.filter((t) => t.groupId === g).map((t) => t.id), windowId, groups.get(g));
    }
  }
}

async function regroup(tabIds, windowId, { title, color, collapsed } = {}) {
  const id = await chrome.tabs.group({ tabIds, createProperties: { windowId } });
  await chrome.tabGroups.update(id, { title: title || '', color: color || 'grey', collapsed: !!collapsed });
  return id;
}

// ---------------------------------------------------------------- duplicates

// Parameters that only record where a click came from. Ambiguous names such as
// "ref", "source" or "id" are left out, because some sites use them to pick content.
const TRACKING = new RegExp('^(utm_\\w+|(fb|g|d|y|tt|tw)clid|msclkid|gbraid|wbraid|gad_source|gad_campaignid|srsltid|_ga|_gl'
  + '|mc_[ce]id|igshid|mkt_tok|_hsenc|_hsmi|li_fat_id|vero_id|oly_(anon|enc)_id)$', 'i');

// What two tabs must share to be duplicates. Everything except tracking tags is compared exactly.
export function duplicateKey(url, ignoreTracking = true) {
  const [, base, search, hash] = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(url);
  if (!ignoreTracking || !search) return url;
  const kept = search.slice(1).split('&').filter((p) => !TRACKING.test(p.split('=')[0]));
  return base + (kept.join('&') ? `?${kept.join('&')}` : '') + (hash || '');
}

// The extra copies of each page. The copy kept is pinned, else active, else most recent.
export function findDuplicates(tabs, ignoreTracking = true) {
  const rank = (t) => [t.pinned ? 1 : 0, t.active ? 1 : 0, t.lastAccessed || 0];
  const kept = new Map();
  const extras = [];
  for (const t of tabs) {
    const url = urlOf(t);
    if (!url || isOrganizer(t) || isBlank(url)) continue;
    const key = duplicateKey(url, ignoreTracking);
    const other = kept.get(key);
    if (!other) { kept.set(key, t); continue; }
    const [a, b] = [rank(t), rank(other)];
    const i = a.findIndex((v, n) => v !== b[n]);
    const better = i >= 0 && a[i] > b[i];
    extras.push(better ? other : t);
    if (better) kept.set(key, t);
  }
  return extras;
}

// ---------------------------------------------------------------- stash
// Each stash has its own storage key, so concurrent writers cannot overwrite each other.

const PREFIX = 'stash:';

export async function listStashes() {
  const all = await chrome.storage.local.get(null);
  return Object.entries(all).filter(([k]) => k.startsWith(PREFIX)).map(([, v]) => v)
    .sort((a, b) => b.created - a.created || a.order - b.order);
}
export const putStash = (s) => chrome.storage.local.set({ [PREFIX + s.id]: s });
export const deleteStash = (id) => chrome.storage.local.remove(PREFIX + id);
export const newStash = (name, items, order = 0) =>
  ({ id: crypto.randomUUID(), name, created: Date.now(), order, items, groups: {} });

// Saves tabs as one stash per window and closes them. Nothing is closed until
// storage has confirmed the write. Blank tabs are closed without being saved.
export async function stashTabs(tabs, beforeClose) {
  tabs = tabs.filter((t) => !isOrganizer(t) && urlOf(t));
  const groups = new Map((await chrome.tabGroups.query({})).map((g) => [g.id, g]));
  const byWindow = Map.groupBy(tabs, (t) => t.windowId);
  const record = {};
  let order = 0, saved = 0;
  for (const list of byWindow.values()) {
    const keep = list.filter((t) => !isBlank(urlOf(t)));
    if (!keep.length) continue;
    const s = newStash(nameFor(keep), keep.map((t) => ({
      url: urlOf(t), title: t.title || urlOf(t), pinned: t.pinned, group: t.groupId,
    })), order++);
    for (const t of keep) {
      const g = groups.get(t.groupId);
      if (g) s.groups[g.id] = { title: g.title, color: g.color };
    }
    record[PREFIX + s.id] = s;
    saved += keep.length;
  }
  if (saved) await chrome.storage.local.set(record);
  if (beforeClose) await beforeClose();
  await chrome.tabs.remove(tabs.map((t) => t.id));
  return saved;
}

function nameFor(tabs) {
  const counts = new Map();
  for (const t of tabs) { const s = siteOf(urlOf(t)); counts.set(s, (counts.get(s) || 0) + 1); }
  const top = [...counts].sort((a, b) => b[1] - a[1]).map(([s]) => s);
  return top.slice(0, 2).join(', ') + (top.length > 2 ? ` + ${top.length - 2} more` : '');
}

// Opens a stash in a new window. Items the browser refuses to open stay stashed.
export async function restoreStash(s) {
  const failed = [];
  const windowId = await withNewWindow(async (id) => {
    const made = new Map();
    for (const item of s.items) {
      try {
        const t = await chrome.tabs.create({ windowId: id, url: item.url, pinned: !!item.pinned, active: false });
        if (s.groups?.[item.group]) made.set(item.group, [...(made.get(item.group) || []), t.id]);
      } catch { failed.push(item); }
    }
    for (const [g, ids] of made) await regroup(ids, id, s.groups[g]);
  });
  if (failed.length) await putStash({ ...s, items: failed }); else await deleteStash(s.id);
  if (failed.length < s.items.length) await chrome.windows.update(windowId, { focused: true });
  return failed.length;
}

// ---------------------------------------------------------------- bookmark HTML

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// The Netscape bookmark format, which every major browser can import.
export function toBookmarkHtml(stashes) {
  const folders = stashes.map((s) => {
    const at = Math.floor(s.created / 1000);
    const links = s.items.map((i) => `        <DT><A HREF="${esc(i.url)}" ADD_DATE="${at}">${esc(i.title)}</A>`);
    return `    <DT><H3 ADD_DATE="${at}">${esc(s.name)}</H3>\n    <DL><p>\n${links.join('\n')}\n    </DL><p>`;
  });
  return `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
${folders.join('\n')}
</DL><p>
`;
}

// One stash per bookmark folder. Bookmarklets and data: URLs are skipped.
export function fromBookmarkHtml(html, fallbackName) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const links = [...doc.querySelectorAll('a[href]')]
    .filter((a) => /^(https?|file|ftp|chrome|edge|about):/i.test(a.getAttribute('href')));
  return [...Map.groupBy(links, (a) => a.closest('dl'))].map(([dl, list], i) => {
    const head = dl?.previousElementSibling;
    const name = head?.tagName === 'H3' ? head.textContent.trim() : '';
    return newStash(name || fallbackName, list.map((a) => {
      const url = a.getAttribute('href');
      return { url, title: a.textContent.trim() || url };
    }), i);
  });
}
