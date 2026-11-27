const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { createGunzip } = require('node:zlib');
async function main() {
  const asset = path.join(__dirname, 'game', 'maps', 'final-world', 'runtime', 'mini.html');
  if (fs.existsSync(asset)) return;
  await pipeline(fs.createReadStream(asset + '.gz'), createGunzip(), fs.createWriteStream(asset + '.tmp'));
  fs.renameSync(asset + '.tmp', asset);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
