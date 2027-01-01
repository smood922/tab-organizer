// Best guess at which tabs are longer reads.
import { urlOf } from './lib.js';

export const LONG_MINUTES = 5;
const WORDS_PER_MINUTE = 230;

const hostList = (names) => new RegExp(`(^|\\.)(${names.trim().split(/\s+/).join('|').replaceAll('.', '\\.')})$`);
// Apps, shops, video and code: never a long read, however much text is on the page.
const NEVER = hostList(`mail.google.com calendar.google.com docs.google.com drive.google.com meet.google.com
  outlook.com outlook.office.com outlook.live.com teams.microsoft.com youtube.com netflix.com vimeo.com twitch.tv spotify.com
  amazon.com ebay.com walmart.com github.com gitlab.com facebook.com instagram.com x.com twitter.com linkedin.com
  claude.ai chatgpt.com gemini.google.com slack.com discord.com trello.com atlassian.net portal.azure.com`);
const ESSAYS = hostList(`substack.com medium.com longreads.com aeon.co theatlantic.com newyorker.com harpers.org nybooks.com
  lrb.co.uk quantamagazine.org nautil.us firstthings.com smithsonianmag.com historytoday.com plato.stanford.edu iep.utm.edu
  britannica.com wikipedia.org wikisource.org gutenberg.org ccel.org arxiv.org jstor.org`);

const isPdf = (url) => /\.pdf([?#]|$)/i.test(url) || /^https?:\/\/arxiv\.org\/pdf\//.test(url);

// From the URL and title alone.
export function looksLong(tab) {
  let u;
  try { u = new URL(urlOf(tab)); } catch { return false; }
  if (!/^(https?|file):$/.test(u.protocol)) return false;
  if (NEVER.test(u.hostname)) return false;
  if (isPdf(u.href)) return true;
  if (u.protocol === 'file:' || u.pathname === '/') return false;
  const path = u.pathname.toLowerCase();
  if (/\/(search|login|signin|account|cart|checkout|category|categories|tags?|topics?|products?|shop|watch|videos?|wiki\/[a-z_]+:.*)(\/|$)/.test(path)) return false;
  const slug = path.split('/').filter(Boolean).at(-1);
  let score = 0;
  if (ESSAYS.test(u.hostname)) score += 2;
  if (/\/(wiki|entries|ebooks|abs|p)\//.test(path)) score += 1;
  if (/\/(articles?|essays?|longform|long-reads?|features?|magazine|papers?|reviews?|sermons?|blog|posts?)\//.test(path)) score += 1;
  if (/\/(19|20)\d\d\/(\d\d?|[a-z]{3})\//.test(path)) score += 1;
  if (slug.split('-').length >= 4) score += 1;
  if ((tab.title || '').split(/\s+/).length >= 7) score += 1;
  return score >= 3;
}

// Runs inside the page, so it must be self-contained. Returns the word count of the
// largest single body of prose, leaving out menus, links, sidebars and code.
function countProse() {
  const SKIP = 'nav,header,footer,aside,a,button,script,style,noscript,template,textarea,select,pre,code,[contenteditable=true]';
  const INLINE = /^(SPAN|B|I|EM|STRONG|U|S|SMALL|SUB|SUP|MARK|FONT|ABBR|CITE|Q|TIME)$/;
  const blocks = new Map();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (n) =>
    n.nodeType === 1 ? (n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP) : NodeFilter.FILTER_ACCEPT);
  while (walker.nextNode()) {
    const words = walker.currentNode.data.match(/\S+/g)?.length;
    if (!words) continue;
    let el = walker.currentNode.parentElement;
    while (INLINE.test(el.tagName)) el = el.parentElement;
    blocks.set(el, (blocks.get(el) || 0) + words);
  }
  // Short blocks are labels, not prose. Each remaining block counts toward the
  // containers just above it, and the best container wins.
  const totals = new Map();
  for (const [block, words] of blocks) {
    if (words < 12) continue;
    for (let el = block, up = 0; el && up < 4; el = el.parentElement, up++) totals.set(el, (totals.get(el) || 0) + words);
  }
  return Math.max(0, ...totals.values());
}

// Minutes to read, or null if the page cannot be read (asleep, restricted, not responding).
async function measure(tab) {
  let timer;
  try {
    const [{ result }] = await Promise.race([
      chrome.scripting.executeScript({ target: { tabId: tab.id }, func: countProse }),
      new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), 3000); }),
    ]);
    return typeof result === 'number' ? Math.round(result / WORDS_PER_MINUTE) : null;
  } catch { return null; } finally { clearTimeout(timer); }
}

const measured = new Map(); // tab id -> { url, minutes }
export const forget = (tabId) => measured.delete(tabId);
export function minutesOf(tab) {
  const m = measured.get(tab.id);
  return m && m.url === urlOf(tab) ? m.minutes : null;
}

// Measures tabs not measured yet, a few at a time. Sleeping tabs are not woken.
export async function measureTabs(tabs) {
  const queue = tabs.filter((t) => {
    const url = urlOf(t);
    return /^https?:/.test(url) && !NEVER.test(new URL(url).hostname) && !isPdf(url)
      && t.status === 'complete' && !t.discarded && measured.get(t.id)?.url !== url;
  });
  const work = async () => {
    for (let t; (t = queue.pop());) measured.set(t.id, { url: urlOf(t), minutes: await measure(t) });
  };
  const n = queue.length;
  await Promise.all(Array.from({ length: 6 }, work));
  return n;
}

// The measured length decides when there is one; otherwise the guess does.
export function isLongRead(tab, useMeasured) {
  const minutes = useMeasured ? minutesOf(tab) : null;
  return minutes === null ? looksLong(tab) : minutes >= LONG_MINUTES;
}
