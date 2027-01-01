// Regenerates icons/*.png:  node test/icons.js
const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch();
  for (const s of [16, 32, 48, 128]) {
    const p = await b.newPage({ viewport: { width: s, height: s } });
    await p.setContent(`<style>*{margin:0}svg{display:block}</style><svg width="${s}" height="${s}" viewBox="0 0 16 16">
      <rect width="16" height="16" rx="3" fill="#0b6e63"/><g fill="#fff"><rect x="3" y="3" width="4" height="10" rx="1"/>
      <rect x="9" y="3" width="4" height="4" rx="1"/><rect x="9" y="9" width="4" height="4" rx="1" fill="#8fdccf"/></g></svg>`);
    await p.screenshot({ path: `${__dirname}/../icons/${s}.png`, omitBackground: true });
  }
  await b.close();
})();
