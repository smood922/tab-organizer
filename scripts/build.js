// Packages the extension into dist/:  node scripts/build.js
//
//   tab-organizer.zip   for Load unpacked
//   tab-organizer-store.zip   for upload to the Chrome Web Store or Edge Add-ons
//   tab-organizer.crx   signed package (CRX3), when CRX_PRIVATE_KEY holds a PEM RSA key
//   updates.xml         update manifest for policy installs, when GITHUB_REPOSITORY is also set
//
// The signing key decides the CRX's extension ID. Lose the key and the ID changes.
const crypto = require('crypto'), fs = require('fs'), path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const FILES = ['manifest.json', 'background.js', 'lib.js', 'reading.js', 'organizer.html', 'organizer.css', 'organizer.js', 'icons'];
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const repo = process.env.GITHUB_REPOSITORY;
const releases = repo && `${process.env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}/releases`;

fs.rmSync(dist, { recursive: true, force: true });

// Zips the extension from a staging folder. `inside` is the folder name within the zip, if any.
function zip(file, contents, inside = '.') {
  const stage = path.join(dist, 'stage');
  const dir = path.join(stage, inside);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of FILES) fs.cpSync(path.join(root, f), path.join(dir, f), { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(contents, null, 2) + '\n');
  execFileSync('zip', ['-qrX', path.join(dist, file), '.'], { cwd: stage });
  fs.rmSync(stage, { recursive: true });
}

zip('tab-organizer.zip', manifest, 'tab-organizer');
console.log(`tab-organizer.zip  version ${manifest.version}`);

// Stores and CRX files assign their own ID, so the unpacked install's "key" is dropped.
// The Chrome Web Store rejects a new item that has one, and wants the manifest at the top level.
const { key: _, ...unkeyed } = manifest;
zip('tab-organizer-store.zip', unkeyed);

if (!process.env.CRX_PRIVATE_KEY) {
  console.log('CRX_PRIVATE_KEY is not set, so no CRX was built');
  return;
}

// ---- CRX3: "Cr24", version, header length, protobuf header, zip
const key = crypto.createPrivateKey(process.env.CRX_PRIVATE_KEY);
if (key.asymmetricKeyType !== 'rsa') throw new Error('CRX_PRIVATE_KEY must be an RSA key');
const publicKey = crypto.createPublicKey(key).export({ type: 'spki', format: 'der' });
const idBytes = crypto.createHash('sha256').update(publicKey).digest().subarray(0, 16);
const id = [...idBytes.toString('hex')].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const varint = (n) => { const out = []; for (; n > 127; n >>>= 7) out.push((n & 127) | 128); return Buffer.from([...out, n]); };
const field = (no, data) => Buffer.concat([varint(no * 8 + 2), varint(data.length), data]);

const packed = { ...unkeyed };
if (releases) packed.update_url = `${releases}/latest/download/updates.xml`;
zip('crx.zip', packed);
const body = fs.readFileSync(path.join(dist, 'crx.zip'));
fs.rmSync(path.join(dist, 'crx.zip'));

const signedData = field(1, idBytes);
const signature = crypto.sign('sha256', Buffer.concat([Buffer.from('CRX3 SignedData\0'), u32(signedData.length), signedData, body]), key);
const header = Buffer.concat([field(2, Buffer.concat([field(1, publicKey), field(2, signature)])), field(10000, signedData)]);
fs.writeFileSync(path.join(dist, 'tab-organizer.crx'), Buffer.concat([Buffer.from('Cr24'), u32(3), u32(header.length), header, body]));
console.log(`tab-organizer.crx  ID ${id}`);

if (releases) {
  fs.writeFileSync(path.join(dist, 'updates.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">
  <app appid="${id}">
    <updatecheck codebase="${releases}/download/v${manifest.version}/tab-organizer.crx" version="${manifest.version}"/>
  </app>
</gupdate>
`);
  fs.writeFileSync(path.join(dist, 'notes.md'), `Extension ID of the CRX: \`${id}\`

Policy value for ExtensionInstallForcelist:

\`\`\`
${id};${packed.update_url}
\`\`\`
`);
}
