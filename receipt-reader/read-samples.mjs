// Reads every image in a folder with the app's own scanner, outside the browser.
// Usage: npm run read -- [folder]   (default: samples)
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import convertHeic from 'heic-convert';
import { createServer } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const folder = path.resolve(here, process.argv[2] || 'samples');
process.chdir(here); // Tesseract keeps its language data in the working folder

// Vite loads the app's TypeScript as the app itself does.
const vite = await createServer({
  root: path.resolve(here, '..'),
  configFile: false,
  logLevel: 'error',
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true }
});
const { readReceiptText, setImagePlatform } = await vite.ssrLoadModule('/src/utils/receiptOcr.ts');
const { parseReceipt } = await vite.ssrLoadModule('/src/utils/receiptParser.ts');

setImagePlatform({
  createCanvas,
  toOcrInput: canvas => canvas.toBuffer('image/png'),
  loadImage: async file => {
    let bytes = Buffer.from(await file.arrayBuffer());
    if (bytes.toString('ascii', 4, 8) === 'ftyp') { // HEIC, as iPhones save
      bytes = Buffer.from(await convertHeic({ buffer: bytes, format: 'JPEG', quality: 0.95 }));
    }
    return Object.assign(await loadImage(bytes), { close() {} });
  }
});

const names = (await readdir(folder)).filter(n => /\.(jpe?g|png|webp|heic|heif)$/i.test(n)).sort();
if (names.length === 0) console.log(`No images in ${folder}`);
const results = [];
for (const name of names) {
  try {
    const text = await readReceiptText(new Blob([await readFile(path.join(folder, name))]));
    results.push({ name, fields: parseReceipt(text), text });
  } catch (err) {
    results.push({ name, error: String(err) });
  }
  const { fields, error } = results.at(-1);
  console.log(name, JSON.stringify(fields ?? error));
}
await writeFile(path.join(folder, 'results.json'), JSON.stringify(results, null, 2));
await vite.close();
process.exit(0); // the OCR worker would otherwise keep Node running
