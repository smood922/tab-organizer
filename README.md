# Tab Organizer (Chrome / Edge)

Plain JavaScript, Manifest V3, no build step, no network requests of its own.

![All windows and their tabs on one page, with three tabs selected](store/1-windows.png)

<details>
<summary>More screenshots</summary>

![Sending selected tabs to a named group](store/2-groups.png)
![Duplicate tabs highlighted across windows](store/3-duplicates.png)
![Stashed tabs saved as lists of links](store/4-stash.png)
![Longer reads found and selected, in the dark theme](store/5-long-reads.png)

</details>

## Install

1. Download `tab-organizer.zip` from the latest release and unzip it somewhere permanent. The browser loads it from there each time it starts.
2. Go to `chrome://extensions` or `edge://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose this folder.

### Extension ID

| Install | ID |
|---|---|
| CRX from a release | `cmopdlnodlljlahjilmcmhfjeokkofpk` |
| Load unpacked | `aijkcmhnjjbgdblnfflnjipeelohgblk` |

The `ExtensionInstallForcelist` policy value for the CRX (see [Installing the CRX](#installing-the-crx)):

```
cmopdlnodlljlahjilmcmhfjeokkofpk;https://github.com/smood922/tab-organizer/releases/latest/download/updates.xml
```

Shortcuts can be changed at `chrome://extensions/shortcuts` (or the `edge://` equivalent).

| Shortcut | Action (also on the toolbar icon's right-click menu, except the first) |
|---|---|
| Alt+Shift+O | Open the organizer (same as clicking the icon) |
| Alt+Shift+G | Gather the current tab's domain into its own window |
| Alt+Shift+S | Stash the current window |
| Alt+Shift+M | Merge all windows into this one |

## In the organizer

- Click, Ctrl+click and Shift+click select tabs. Double-click goes to a tab.
- With tabs selected: `1`-`9` moves them to that window, `N` to a new window, `R` refreshes, `S` stashes, `Delete` closes, `Esc` clears.
- `G` (or Group…) sends the selected tabs to a tab group: click an existing one, or type a name and press
  Enter. A name already in use adds to that group. You can also drop tabs on a group's heading, and
  clicking the heading selects the whole group. The browser removes a group when its last tab leaves.
- To refresh one tab, use the ↻ on its row. For a whole window, click All, then press `R`.
- `/` filters; `Enter` then selects every match.
- Drag tabs to any position, or drag a window's header onto another window to merge them.
- **Long reads** in the sidebar: click the name to select the likely ones, or Group to put them in a
  "Long reads" tab group. `L` adds the selected tabs to that group.
- Duplicate tabs (the same URL, in any window) are highlighted. Tracking tags such as `utm_source` and `fbclid`
  are ignored unless you untick that option; the rest of the URL, including any `#section`, must match.
  **Close duplicates** closes the
  highlighted ones and keeps the copy marked "keeping": a pinned one if there is one, then one that is
  the active tab in its window, then the most recently used.
- Moves, merges, gathers and sorts can be undone from the message that appears.

## How long reads are guessed

By default, from the URL and title only: essay and reference sites, PDFs, dated or article-style
paths, long headlines. Turn on **Read pages to judge length** for a much better answer. It asks for
access to all sites, counts the words in the main text of each open tab, and treats 5 minutes or more
(at 230 words a minute) as long. The counting happens in the browser and nothing is sent or saved.
Sleeping tabs are not woken, and they and PDFs fall back to the guess. Unticking gives the access back.

Pinned tabs and tabs in your own groups are left alone. The site lists and threshold are at the top of `reading.js`.

## Where the stash lives

In `chrome.storage.local`, in this browser profile only. It is not synced, and
**removing the extension deletes it**. Use Export to keep a copy: the file is
standard bookmark HTML, which any browser (or Import here) can read.

## Privacy

Nothing leaves your browser. See the [privacy policy](PRIVACY.md).

## Limits

- Incognito/InPrivate windows are excluded on purpose, so their URLs are never saved.
- "One domain" uses a short built-in list of suffixes like `.co.uk`, not the full Public Suffix List.

## Updating

Replace the files in the same folder, then click the reload arrow on the extensions page. Do not
remove the extension first, because that deletes the stash.

## Releases

`.github/workflows/release.yml` tests every push and pull request. Pushing a version tag also builds
and publishes a GitHub release with `tab-organizer.zip` (for Load unpacked), `tab-organizer-store.zip`
(for store uploads), a signed `tab-organizer.crx` and `updates.xml`.

### One-time setup: the signing key

The key decides the CRX's extension ID, so create it once and back it up somewhere safe, outside this
repository. In PowerShell 7.3 or later, with the GitHub CLI signed in:

```powershell
$rsa = [Security.Cryptography.RSA]::Create(2048)
Set-Content "$HOME\tab-organizer.pem" $rsa.ExportPkcs8PrivateKeyPem()
Get-Content "$HOME\tab-organizer.pem" -Raw | gh secret set CRX_PRIVATE_KEY --repo smood922/tab-organizer
```

### Each release

Raise `version` in `manifest.json`, commit and push, then push a matching tag:

```powershell
git tag v1.4.0
git push origin v1.4.0
```

### Installing the CRX

Chrome and Edge on Windows and macOS block a CRX that is dragged in from outside their stores. It has to
come through the `ExtensionInstallForcelist` policy on a managed computer. The exact policy
value is under [Extension ID](#extension-id), and installed copies then update from the latest release. This needs the repository
to be public, because browsers cannot sign in to download from a private one. On an unmanaged computer,
use the zip with Load unpacked, or publish `tab-organizer-store.zip` to a store.

The CRX and the unpacked install have different IDs, so they keep separate stashes. Use Export and Import
to move a stash between them. Don't run both at once.

## Chrome Web Store

Everything for the store listing is in [`store/`](store): the description and links to paste in are in
[LISTING.md](store/LISTING.md), next to the screenshots and promo tile. `node store/screenshots.js`
retakes the images from the real extension, using invented sites.

Upload `tab-organizer-store.zip`, from a release or from `node scripts/build.js`. The other zip is for
Load unpacked, and the store rejects it with "key field is not allowed in manifest".

## Tests

`npm ci`, `npx playwright install chromium`, then `npm test`. Setting `SHARD=1/3` and so on runs a part,
so the shards can run in parallel.
