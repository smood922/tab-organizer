import { openOrganizer, gatherSite, stashTabs, mergeWindows, getWindows, siteOf, urlOf } from './lib.js';

const ACTIONS = {
  open: () => openOrganizer(),
  async gather(tab) {
    const { joinSubdomains = true } = await chrome.storage.local.get('joinSubdomains');
    await gatherSite(siteOf(urlOf(tab), joinSubdomains), joinSubdomains);
  },
  async stash(tab) {
    const { stashPinned = false } = await chrome.storage.local.get('stashPinned');
    const tabs = (await chrome.tabs.query({ windowId: tab.windowId })).filter((t) => stashPinned || !t.pinned);
    // Show the stash before closing: closing the last window would quit the browser.
    await stashTabs(tabs, () => openOrganizer('#stash'));
  },
  async merge(tab) {
    await mergeWindows((await getWindows()).map((w) => w.id), tab.windowId);
  },
};

async function run(name, tab) {
  try {
    tab ??= (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
    if (tab || name === 'open') await ACTIONS[name](tab);
  } catch (e) { console.error(`Tab Organizer: ${name} failed`, e); }
}

chrome.action.onClicked.addListener(() => run('open'));
chrome.commands.onCommand.addListener((name, tab) => run(name, tab));
chrome.contextMenus.onClicked.addListener((info, tab) => run(info.menuItemId, tab));

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  const add = (id, title) => chrome.contextMenus.create({ id, title, contexts: ['action'] });
  add('gather', "Gather this tab's domain into its own window");
  add('stash', "Stash this window's tabs");
  add('merge', 'Merge all windows into this one');
});
