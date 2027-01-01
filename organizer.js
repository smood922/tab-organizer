import * as lib from './lib.js';
import { isLongRead, minutesOf, measureTabs, forget, LONG_MINUTES } from './reading.js';

const $ = (id) => document.getElementById(id);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function h(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children.filter((c) => c !== null));
  return el;
}
const favicon = (url) => h('img', {
  alt: '', draggable: false, src: chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(url)}&size=16`),
});
const GROUP_COLORS = { grey: '#80868b', blue: '#4285f4', red: '#d93025', yellow: '#f0b400', green: '#1e8e3e',
  pink: '#d01884', purple: '#9334e6', cyan: '#12a4b0', orange: '#fa903e' };

let windows = [];         // normal windows, each with .tabs minus this page's own tab
let groups = new Map();
let stashes = [];
let myWindow = null;
let myTab = null;
let settings = { joinSubdomains: true, stashPinned: false, readPages: false, ignoreTracking: true };
let mayRead = false;      // site access can be revoked from the browser's own settings
const selected = new Set();
let lastClicked = null;
let extras = new Set();   // ids of the tabs "Close duplicates" would close
let repeated = new Set(); // duplicate keys of pages open more than once
let drag = null;          // { tabs: [ids] } or { windowId }
let busy = false;

const allTabs = () => windows.flatMap((w) => w.tabs);
const site = (tab) => lib.siteOf(lib.urlOf(tab), settings.joinSubdomains);
const LONG_READS = 'Long reads';
const reading = () => settings.readPages && mayRead;
// Pinned tabs and tabs already in one of the user's own groups are left where they are.
const longReads = () => allTabs().filter((t) => !t.pinned && isLongRead(t, reading())
  && (!groups.has(t.groupId) || groups.get(t.groupId).title === LONG_READS));
const dupKey = (tab) => lib.duplicateKey(lib.urlOf(tab), settings.ignoreTracking);
const duplicates = () => lib.findDuplicates(allTabs(), settings.ignoreTracking);
const query = () => $('search').value.trim().toLowerCase();
const matches = (title, url) => query().split(/\s+/).every((q) => `${title} ${url}`.toLowerCase().includes(q));
const visible = () => allTabs().filter((t) => matches(t.title, lib.urlOf(t)));
// Selected ids in on-screen order, so moved tabs keep their relative order.
const picked = () => allTabs().filter((t) => selected.has(t.id));

// ---------------------------------------------------------------- refresh

const ALL_SITES = { origins: ['http://*/*', 'https://*/*'] };

async function refresh() {
  if (busy || drag) return;
  const [wins, grps, me, list, allowed] = await Promise.all([
    lib.getWindows(), chrome.tabGroups.query({}), chrome.tabs.getCurrent(), lib.listStashes(),
    chrome.permissions.contains(ALL_SITES),
  ]);
  if (busy || drag) return;
  mayRead = allowed;
  myTab = me.id;
  myWindow = me.windowId;
  groups = new Map(grps.map((g) => [g.id, g]));
  windows = wins.map((w) => ({ ...w, tabs: w.tabs.filter((t) => t.id !== myTab) }));
  stashes = list;
  const ids = new Set(allTabs().map((t) => t.id));
  for (const id of selected) if (!ids.has(id)) selected.delete(id);
  render();
  if (reading() && await measureTabs(allTabs()) && !busy && !drag) render();
}
let timer;
const refreshSoon = () => { clearTimeout(timer); timer = setTimeout(refresh, 120); };

function render() {
  const onStash = location.hash === '#stash';
  $('windows-view').hidden = $('window-tools').hidden = onStash;
  $('stash-view').hidden = $('stash-tools').hidden = !onStash;
  $('nav-windows').ariaCurrent = onStash ? null : 'page';
  $('nav-stash').ariaCurrent = onStash ? 'page' : null;
  $('tab-count').textContent = allTabs().length;
  $('stash-count').textContent = stashes.reduce((n, s) => n + s.items.length, 0);
  if (onStash) renderStash(); else renderWindows();
  renderSelection();
}

function renderWindows() {
  const scroll = new Map([...document.querySelectorAll('.win')].map((c) => [c.dataset.id, c.querySelector('ul').scrollTop]));
  const left = $('columns').scrollLeft;
  const focusedTab = document.activeElement?.closest?.('.tab')?.dataset.id;

  const dupes = duplicates();
  extras = new Set(dupes.map((t) => t.id));
  repeated = new Set(dupes.map(dupKey));

  $('columns').replaceChildren(...windows.map(column),
    h('div', { id: 'new-window' }, 'Drop here for a new window'));
  for (const c of document.querySelectorAll('.win')) c.querySelector('ul').scrollTop = scroll.get(c.dataset.id) || 0;
  $('columns').scrollLeft = left;
  if (focusedTab) document.querySelector(`.tab[data-id="${focusedTab}"]`)?.focus({ preventScroll: true });

  const reads = longReads();
  const loose = reads.filter((t) => !groups.has(t.groupId));
  $('reads').replaceChildren(h('li', {},
    h('button', { className: 'pick', title: 'Select the tabs that look like longer reads', onclick: () => { $('search').value = ''; pick(longReads()); renderWindows(); } },
      h('b', {}, LONG_READS), h('span', {}, String(reads.length))),
    h('button', { className: 'gather', disabled: !loose.length, title: `Put them in a "${LONG_READS}" tab group`, onclick: () => groupReads(loose) }, 'Group')));

  const counts = new Map();
  for (const t of allTabs()) counts.set(site(t), (counts.get(site(t)) || 0) + 1);
  $('domains').replaceChildren(...[...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, n]) =>
    h('li', {},
      h('button', { className: 'pick', title: `Select all ${name} tabs`, onclick: () => selectSite(name) },
        h('b', {}, name), h('span', {}, String(n))),
      h('button', { className: 'gather', title: `Move every ${name} tab into one window`, onclick: () => gather(name) }, 'Gather'))));

  $('dedupe').textContent = extras.size ? `Close ${plural(extras.size, 'duplicate')}` : 'No duplicates';
  $('dedupe').disabled = !extras.size;
  $('merge-all').disabled = windows.length < 2;
  $('join').checked = settings.joinSubdomains;
  $('stash-pinned').checked = settings.stashPinned;
  $('read-pages').checked = reading();
  $('ignore-tracking').checked = settings.ignoreTracking;
}

function column(win, i) {
  const shown = win.tabs.filter((t) => matches(t.title, lib.urlOf(t)));
  const count = query() ? `${shown.length} of ${win.tabs.length}` : win.tabs.length;
  const sort = h('select', { title: 'Sort this window', onchange: () => sortWindows([win.id], sort.value) },
    new Option('Sort', ''), new Option('By domain', 'domain'), new Option('By title', 'title'), new Option('By last used', 'recent'));
  sort.setAttribute('aria-label', `Sort window ${i + 1}`);

  const head = h('div', { className: 'head', draggable: true, title: 'Drag onto another window to merge' },
    h('h2', {}, `${i + 1}. ${win.id === myWindow ? 'This window' : 'Window'} `, h('span', {}, String(count))),
    sort,
    h('button', { title: 'Select every tab shown here', onclick: () => pick(shown) }, 'All'),
    h('button', { title: 'Save these tabs to the stash and close them', onclick: () => stash(stashable(win.tabs)) }, 'Stash'));
  const col = h('section', { className: 'win' }, head, h('ul', {}, ...shown.flatMap((t, n) =>
    (groups.has(t.groupId) && shown[n - 1]?.groupId !== t.groupId ? [groupHeading(groups.get(t.groupId)), row(t)] : [row(t)]))));
  col.dataset.id = win.id;
  return col;
}

const groupName = (g) => g.title || `Unnamed ${g.color} group`;
function dot(g) {
  const el = h('span', { className: 'dot' });
  el.style.background = GROUP_COLORS[g.color];
  return el;
}
function groupHeading(g) {
  const li = h('li', { className: 'group', title: 'Click to select this group. Drop tabs here to add them to it.',
    onclick: () => pick(allTabs().filter((t) => t.groupId === g.id)) }, dot(g), groupName(g));
  li.dataset.group = g.id;
  return li;
}

function row(tab) {
  const group = groups.get(tab.groupId);
  const li = h('li', { className: 'tab', draggable: true, tabIndex: 0, title: `${tab.title}\n${lib.urlOf(tab)}` },
    favicon(lib.urlOf(tab)), h('span', { className: 'name' }, tab.title || lib.urlOf(tab)),
    reading() && minutesOf(tab) >= LONG_MINUTES ? h('span', { className: 'note' }, `${minutesOf(tab)} min`) : null,
    tab.pinned ? h('span', { className: 'note' }, 'pinned') : null,
    extras.has(tab.id) ? h('span', { className: 'note dup', title: 'Another copy is open. "Close duplicates" closes this one.' }, 'duplicate')
      : repeated.has(dupKey(tab)) ? h('span', { className: 'note dup', title: 'Open more than once. "Close duplicates" keeps this one.' }, 'keeping') : null,
    tab.audible ? h('span', { className: 'note' }, 'playing') : null,
    tab.status === 'loading' ? h('span', { className: 'note' }, 'loading') : null,
    h('button', { className: 'x reload', title: 'Refresh tab', tabIndex: -1 }, '↻'),
    h('button', { className: 'x', title: 'Close tab', tabIndex: -1 }, '✕'));
  li.dataset.id = tab.id;
  li.classList.toggle('sel', selected.has(tab.id));
  li.classList.toggle('active', tab.active);
  li.classList.toggle('extra', extras.has(tab.id));
  if (group) { li.style.borderLeftColor = GROUP_COLORS[group.color]; li.title += `\nGroup: ${group.title || group.color}`; }
  return li;
}

function renderSelection() {
  const tabs = picked();
  $('selection').hidden = !tabs.length || location.hash === '#stash';
  if ($('selection').hidden) $('group-panel').hidden = true;
  for (const el of document.querySelectorAll('.tab')) el.classList.toggle('sel', selected.has(+el.dataset.id));
  if ($('selection').hidden) return;
  $('selection').replaceChildren(
    h('b', {}, `${tabs.length} selected`), 'Move to',
    ...windows.map((w, i) => h('button', { title: i < 9 ? `Key: ${i + 1}` : '', onclick: () => moveTo(w.id) }, String(i + 1))),
    h('button', { title: 'Key: N', onclick: () => moveTo(null) }, 'New window'),
    h('button', { title: 'Key: G. Add to a tab group, or create one', onclick: openGroupPanel }, 'Group…'),
    h('span', { className: 'sep' }),
    h('button', { title: 'Key: R', onclick: () => reload(tabs) }, 'Refresh'),
    h('button', { title: 'Key: S', onclick: () => stash(tabs) }, 'Stash'),
    h('button', { title: 'Key: Delete', onclick: () => close(tabs) }, 'Close'),
    h('button', { title: 'Key: Esc', onclick: clearSelection }, 'Clear'));
}

// ---------------------------------------------------------------- actions

let toastTimer;
function toast(message, label, action) {
  $('toast').replaceChildren(message, ...(label ? [h('button', { onclick: () => { $('toast').hidden = true; action(); } }, label)] : []));
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 9000);
}

// Runs one operation at a time, holding redraws until it is finished.
async function act(fn) {
  if (busy) return;
  busy = true;
  try { await fn(); } catch (e) { toast(`That did not finish: ${e.message}`); } finally {
    busy = false;
    await refresh();
  }
}
// The same, for operations that rearrange tabs: these can be undone.
const rearrange = (fn) => act(async () => {
  const before = await lib.snapshot();
  const undo = () => act(async () => { await lib.restoreLayout(before); toast('Layout restored'); });
  try { toast(await fn(), 'Undo', undo); } catch (e) { toast(`That did not finish: ${e.message}`, 'Undo', undo); }
});

const windowName = (id) => (id === null ? 'a new window' : `window ${windows.findIndex((w) => w.id === id) + 1}`);

function move(ids, windowId, beforeId) {
  if (!ids.length) return;
  rearrange(async () => {
    const name = windowName(windowId);
    await lib.moveTabs(ids, windowId, beforeId);
    selected.clear();
    return `Moved ${plural(ids.length, 'tab')} to ${name}`;
  });
}
const moveTo = (windowId) => move(picked().map((t) => t.id), windowId);
const merge = (sourceIds, targetId) => rearrange(async () => {
  const name = windowName(targetId);
  return `Merged ${plural(await lib.mergeWindows(sourceIds, targetId), 'window')} into ${name}`;
});
const gather = (name) => rearrange(async () => {
  const n = await lib.gatherSite(name, settings.joinSubdomains, false);
  return n ? `Gathered ${name}: ${plural(n, 'tab')} moved` : `${name} already has its own window`;
});
const group = (tabs, idOrName, windowId, color) => rearrange(async () => {
  const g = await lib.groupTabs(tabs.map((t) => t.id), idOrName, windowId, color);
  selected.clear();
  return `Added ${plural(tabs.length, 'tab')} to "${groupName(g)}" in ${windowName(g.windowId)}`;
});
const groupReads = (tabs) => group(tabs, LONG_READS, myWindow, 'green');
// A new group is made where the tabs already are, or in this window if they are spread out.
function groupPicked(idOrName) {
  const tabs = picked();
  if (!tabs.length || busy) return;
  $('group-panel').hidden = true;
  const same = tabs.every((t) => t.windowId === tabs[0].windowId);
  group(tabs, idOrName, same ? tabs[0].windowId : myWindow);
}
function openGroupPanel() {
  const list = [...groups.values()].sort((a, b) => groupName(a).localeCompare(groupName(b)));
  $('group-list').replaceChildren(...list.map((g) =>
    h('button', { type: 'button', onclick: () => groupPicked(g.id) }, dot(g), groupName(g))),
    ...(list.some((g) => g.title === LONG_READS) ? [] : [
      h('button', { type: 'button', title: 'Key: L', onclick: () => groupReads(picked()) }, LONG_READS)]));
  $('group-name').value = '';
  $('group-panel').hidden = false;
  $('group-name').focus();
}
function sortWindows(ids, by) {
  if (by) rearrange(async () => { for (const id of ids) await lib.sortWindow(id, by); return `Sorted ${plural(ids.length, 'window')}`; });
}

const stashable = (tabs) => tabs.filter((t) => settings.stashPinned || !t.pinned);
function stash(tabs) {
  if (!tabs.length) return toast('Nothing to stash here');
  act(async () => {
    const n = await lib.stashTabs(tabs);
    toast(`Stashed ${plural(n, 'tab')}`, 'View stash', () => { location.hash = '#stash'; });
  });
}
const reload = (tabs) => act(async () => {
  const results = await Promise.allSettled(tabs.map((t) => chrome.tabs.reload(t.id)));
  const failed = results.filter((r) => r.status === 'rejected').length;
  toast(`Refreshing ${plural(tabs.length - failed, 'tab')}` + (failed ? `; ${failed} could not be refreshed` : ''));
});
function close(tabs) {
  if (!tabs.length) return;
  act(async () => {
    await chrome.tabs.remove(tabs.map((t) => t.id));
    toast(`Closed ${plural(tabs.length, 'tab')}`, 'Reopen', () => act(async () => {
      const open = new Set((await lib.getWindows()).map((w) => w.id));
      let failed = 0;
      for (const t of tabs) {
        const where = open.has(t.windowId) ? { windowId: t.windowId, index: t.index } : {};
        await chrome.tabs.create({ url: lib.urlOf(t), pinned: t.pinned, active: false, ...where }).catch(() => failed++);
      }
      if (failed) toast(`${plural(failed, 'tab')} could not be reopened`);
    }));
  });
}

async function goTo(id) {
  const tab = await chrome.tabs.update(id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}

// ---------------------------------------------------------------- selection

function pick(tabs) { selected.clear(); for (const t of tabs) selected.add(t.id); renderSelection(); }
const clearSelection = () => pick([]);
const selectSite = (name) => { $('search').value = ''; pick(allTabs().filter((t) => site(t) === name)); renderWindows(); };

function clickRow(id, { ctrlKey, metaKey, shiftKey }) {
  const order = visible().map((t) => t.id);
  const add = ctrlKey || metaKey;
  if (shiftKey && order.includes(lastClicked)) {
    if (!add) selected.clear();
    const [a, b] = [order.indexOf(lastClicked), order.indexOf(id)].sort((x, y) => x - y);
    for (const t of order.slice(a, b + 1)) selected.add(t);
  } else {
    if (add) { if (!selected.delete(id)) selected.add(id); } else {
      const only = selected.size === 1 && selected.has(id);
      selected.clear();
      if (!only) selected.add(id);
    }
    lastClicked = id;
  }
  renderSelection();
}

// The next or previous tab row, stepping over group headings.
function beside(el, way) {
  do el = el[`${way}ElementSibling`]; while (el && !el.matches('.tab'));
  return el;
}

const columns = $('columns');
const rowId = (e) => { const el = e.target.closest('.tab'); return el ? +el.dataset.id : null; };
columns.addEventListener('click', (e) => {
  const id = rowId(e);
  if (id === null) return;
  if (e.target.closest('.reload')) reload(allTabs().filter((t) => t.id === id));
  else if (e.target.closest('.x')) close(allTabs().filter((t) => t.id === id));
  else if (e.detail < 2) clickRow(id, e);
});
columns.addEventListener('dblclick', (e) => { const id = rowId(e); if (id !== null && !e.target.closest('.x')) goTo(id); });
columns.addEventListener('auxclick', (e) => {
  const id = rowId(e);
  if (e.button === 1 && id !== null) close(allTabs().filter((t) => t.id === id));
});

document.addEventListener('keydown', (e) => {
  if (location.hash === '#stash') return;
  const typing = e.target.matches('input:not([type=checkbox]), select');
  if (e.target === $('search')) {
    if (e.key === 'Enter') { pick(visible()); e.target.blur(); }
    if (e.key === 'Escape') { e.target.value = ''; e.target.blur(); renderWindows(); }
  }
  if (typing || e.altKey) return;
  const focused = e.target.closest('.tab');
  if ((e.ctrlKey || e.metaKey) && e.key === 'a') { e.preventDefault(); pick(visible()); return; }
  if (e.key === ' ' && focused) { e.preventDefault(); clickRow(+focused.dataset.id, { ctrlKey: !e.shiftKey, shiftKey: e.shiftKey }); return; }
  if (e.ctrlKey || e.metaKey) return;
  if (e.key === '/') { e.preventDefault(); $('search').focus(); }
  else if (e.key === 'Escape') clearSelection();
  else if (focused && e.key === 'Enter' && e.target === focused) goTo(+focused.dataset.id);
  else if (focused && e.key === 'ArrowDown') { e.preventDefault(); beside(focused, 'next')?.focus(); }
  else if (focused && e.key === 'ArrowUp') { e.preventDefault(); beside(focused, 'previous')?.focus(); }
  else if (!selected.size) return;
  else if (/^[1-9]$/.test(e.key) && windows[e.key - 1]) moveTo(windows[e.key - 1].id);
  else if (e.key === 'n') moveTo(null);
  else if (e.key === 'g') { e.preventDefault(); openGroupPanel(); }
  else if (e.key === 'l') groupReads(picked());
  else if (e.key === 'r') reload(picked());
  else if (e.key === 's') stash(picked());
  else if (e.key === 'Delete') close(picked());
});

// ---------------------------------------------------------------- drag and drop

columns.addEventListener('dragstart', (e) => {
  const id = rowId(e);
  if (id !== null) {
    if (!selected.has(id)) { pick([{ id }]); lastClicked = id; }
    drag = { tabs: picked().map((t) => t.id) };
  } else if (e.target.closest('.head')) drag = { windowId: +e.target.closest('.win').dataset.id };
  else return;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', '');
});
const clearMarks = () => { for (const el of columns.querySelectorAll('.over, .before')) el.classList.remove('over', 'before'); };
const dropSpot = (e) => {
  const zone = (drag.tabs && e.target.closest('.group')) || e.target.closest('.win, #new-window');
  let before = drag.tabs ? e.target.closest('.tab') : null;
  if (before) {
    const box = before.getBoundingClientRect();
    if (e.clientY > box.top + box.height / 2) before = beside(before, 'next');
  }
  return { zone, before };
};
columns.addEventListener('dragover', (e) => {
  if (!drag) return;
  const { zone, before } = dropSpot(e);
  clearMarks();
  if (!zone || (drag.windowId && zone.id === 'new-window')) return;
  e.preventDefault();
  zone.classList.add('over');
  before?.classList.add('before');
});
columns.addEventListener('drop', (e) => {
  if (!drag) return;
  e.preventDefault();
  const { zone, before } = dropSpot(e);
  const what = drag;
  drag = null;
  clearMarks();
  if (!zone) return;
  if (zone.dataset.group) { group(allTabs().filter((t) => what.tabs.includes(t.id)), +zone.dataset.group); return; }
  const target = zone.id === 'new-window' ? null : +zone.dataset.id;
  if (what.tabs) move(what.tabs, target, before ? +before.dataset.id : null);
  else if (target && target !== what.windowId) merge([what.windowId], target);
});
document.addEventListener('dragend', () => { drag = null; clearMarks(); refreshSoon(); });

// ---------------------------------------------------------------- stash view

function renderStash() {
  if (document.activeElement?.matches('.stash .head input')) return; // mid-rename
  const cards = stashes.map((s) => [s, s.items.filter((i) => matches(i.title, i.url))]).filter(([, items]) => items.length);
  $('export-all').disabled = !stashes.length;
  $('stash-view').replaceChildren(...(cards.length ? cards.map(([s, items]) => stashCard(s, items)) : [
    h('p', { className: 'empty' }, stashes.length ? 'No stashed tabs match the filter.'
      : 'Nothing stashed yet. Stash a window or a selection and its tabs are saved here as a list of links.')]));
}

function stashCard(s, items) {
  const name = h('input', { value: s.name, title: 'Rename', onchange: () => act(() => lib.putStash({ ...s, name: name.value.trim() || s.name })) });
  name.setAttribute('aria-label', 'Stash name');
  name.onkeydown = (e) => { if (e.key === 'Enter') name.blur(); };
  return h('section', { className: 'stash' },
    h('div', { className: 'head' }, name,
      h('time', {}, `${plural(s.items.length, 'tab')}, ${new Date(s.created).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`),
      h('button', { title: 'Open all in a new window and remove from the stash', onclick: () => act(async () => {
        const failed = await lib.restoreStash(s);
        toast(failed ? `${plural(failed, 'tab')} could not be opened and stayed in the stash` : `Restored ${plural(s.items.length, 'tab')}`);
      }) }, 'Restore'),
      h('button', { onclick: () => download([s], s.name) }, 'Export'),
      h('button', { onclick: () => act(async () => {
        await lib.deleteStash(s.id);
        toast(`Deleted "${s.name}"`, 'Undo', () => act(() => lib.putStash(s)));
      }) }, 'Delete')),
    h('ul', { className: 'links' }, ...items.map((item) => h('li', {},
      favicon(item.url),
      h('a', { href: item.url, title: item.url, onclick: (e) => {
        // Extension pages may not link to browser pages, so open through the API.
        e.preventDefault();
        chrome.tabs.create({ url: item.url, active: false }).catch((err) => toast(`Could not open: ${err.message}`));
      } }, item.title),
      h('span', { className: 'site' }, lib.siteOf(item.url, false)),
      h('button', { title: 'Remove from stash', onclick: () => act(async () => {
        const rest = s.items.filter((i) => i !== item);
        await (rest.length ? lib.putStash({ ...s, items: rest }) : lib.deleteStash(s.id));
        toast(`Removed "${item.title}"`, 'Undo', () => act(() => lib.putStash(s)));
      }) }, '✕')))));
}

function download(list, name) {
  const url = URL.createObjectURL(new Blob([lib.toBookmarkHtml(list)], { type: 'text/html' }));
  h('a', { href: url, download: `${name.replace(/[^\w.-]+/g, '_')}.html` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------------------------------------------------------------- wiring

const setting = (key, value) => { settings[key] = value; chrome.storage.local.set({ [key]: value }); render(); };
$('nav-windows').onclick = () => { location.hash = ''; };
$('nav-stash').onclick = () => { location.hash = '#stash'; };
$('search').oninput = render;
$('sort-all').onchange = (e) => { sortWindows(windows.map((w) => w.id), e.target.value); e.target.value = ''; };
$('merge-all').onclick = () => merge(windows.map((w) => w.id), myWindow);
$('dedupe').onclick = () => close(duplicates());
$('stash-all').onclick = () => stash(stashable(allTabs()));
$('join').onchange = (e) => setting('joinSubdomains', e.target.checked);
$('stash-pinned').onchange = (e) => setting('stashPinned', e.target.checked);
$('group-panel').onsubmit = (e) => {
  e.preventDefault();
  const name = $('group-name').value.trim();
  if (name) groupPicked(name);
};
$('group-panel').onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); $('group-panel').hidden = true; } };
$('ignore-tracking').onchange = (e) => setting('ignoreTracking', e.target.checked);
$('read-pages').onchange = async (e) => {
  const on = e.target.checked;
  // The request has to come first: the browser only allows it directly from a click.
  if (on) mayRead = await chrome.permissions.request(ALL_SITES).catch(() => false);
  else await chrome.permissions.remove(ALL_SITES).catch(() => {});
  setting('readPages', on && mayRead);
  refresh();
};
$('export-all').onclick = () => download(stashes, `tab-stash-${new Date().toISOString().slice(0, 10)}`);
$('import').onclick = () => $('import-file').click();
$('import-file').onchange = (e) => act(async () => {
  const [file] = e.target.files;
  if (!file) return;
  const list = lib.fromBookmarkHtml(await file.text(), file.name.replace(/\.html?$/i, ''));
  e.target.value = '';
  for (const s of list) await lib.putStash(s);
  toast(list.length ? `Imported ${plural(list.reduce((n, s) => n + s.items.length, 0), 'link')}` : 'No links found in that file');
});
window.addEventListener('hashchange', render);
chrome.tabs.onUpdated.addListener((id, change) => { if (change.status) forget(id); });

for (const ev of ['onCreated', 'onUpdated', 'onMoved', 'onActivated', 'onAttached', 'onDetached', 'onRemoved', 'onReplaced']) chrome.tabs[ev].addListener(refreshSoon);
for (const ev of ['onCreated', 'onRemoved']) chrome.windows[ev].addListener(refreshSoon);
chrome.tabGroups.onUpdated.addListener(refreshSoon);
chrome.storage.local.onChanged.addListener(refreshSoon);

settings = await chrome.storage.local.get(settings);
await refresh();
