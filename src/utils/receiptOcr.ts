// Reads the text off a receipt photo entirely in the browser with Tesseract.js.
// The image is never uploaded. The OCR engine and English language data are
// downloaded from a public CDN on first use, so the library is imported lazily
// to keep it out of the main bundle.
import type { Worker } from 'tesseract.js';
import { cityLineIndex, findAddress, isStreetLine } from './receiptContact';
import { parseReceipt } from './receiptParser';

let workerPromise: Promise<Worker> | null = null;

const getWorker = (): Promise<Worker> => {
  if (!workerPromise) {
    workerPromise = import('tesseract.js')
      .then(({ createWorker }) => createWorker('eng'))
      .catch(err => {
        workerPromise = null; // e.g. offline on first use — allow a retry
        throw err;
      });
  }
  return workerPromise;
};

/** How images are decoded and drawn. The browser's own, unless replaced to run outside one. */
let platform = {
  loadImage: (file: Blob): Promise<ImageBitmap> => createImageBitmap(file),
  createCanvas: (width: number, height: number): HTMLCanvasElement =>
    Object.assign(document.createElement('canvas'), { width, height }),
  // What the OCR engine is handed. Outside a browser it can't take a canvas.
  toOcrInput: (canvas: HTMLCanvasElement): HTMLCanvasElement | Uint8Array => canvas
};

export const setImagePlatform = (replacement: typeof platform): void => {
  platform = replacement;
};

/** Greyscale at a size Tesseract handles well: big photos slow it down, tiny ones lose characters. */
const prepareImage = async (file: Blob): Promise<HTMLCanvasElement> => {
  const bitmap = await platform.loadImage(file);
  const longest = Math.max(bitmap.width, bitmap.height);
  const scale = longest > 2400 ? 2400 / longest : longest < 1200 ? 2 : 1;
  const canvas = platform.createCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas is not available.');
  context.fillStyle = '#fff'; // transparent screenshots would otherwise turn black
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.filter = 'grayscale(1) contrast(1.3)';
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
};

/** Trim away the table around the receipt, so the print gets more of the pixels. */
const cropToPaper = async (file: Blob): Promise<HTMLCanvasElement | undefined> => {
  const full = await prepareImage(file);
  const paper = paperBounds(full);
  const share = (paper.width * paper.height) / (full.width * full.height);
  // Nothing to trim on a scan or screenshot; a tiny box means the guess is wrong.
  if (share > 0.85 || share < 0.15) return undefined;
  const scale = 2400 / Math.max(paper.width, paper.height);
  const canvas = platform.createCanvas(Math.round(paper.width * scale), Math.round(paper.height * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas is not available.');
  context.drawImage(full, paper.left, paper.top, paper.width, paper.height, 0, 0, canvas.width, canvas.height);
  return canvas;
};

const rotate = (source: HTMLCanvasElement, degrees: number): HTMLCanvasElement => {
  const sideways = degrees % 180 !== 0;
  const canvas = platform.createCanvas(
    sideways ? source.height : source.width, sideways ? source.width : source.height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas is not available.');
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((degrees * Math.PI) / 180);
  context.drawImage(source, -source.width / 2, -source.height / 2);
  return canvas;
};

// Tesseract's confidence (0-100). Sideways or upside-down text comes out as
// noise scoring around 40 or less; a readable receipt scores well above this.
const READABLE = 60;

// A sideways read can still score well on noise, but it almost never produces
// prices. A receipt read the right way up shows at least two.
const hasPrices = (text: string): boolean => (text.match(/\d[.,]\d{2}(?!\d)/g)?.length || 0) >= 2;

/** Where the paper is in the photo: the bright area against a darker table. */
const paperBounds = (image: HTMLCanvasElement) => {
  const width = 200;
  const height = Math.max(1, Math.round((image.height / image.width) * width));
  const small = platform.createCanvas(width, height);
  const context = small.getContext('2d');
  if (!context) throw new Error('Canvas is not available.');
  context.drawImage(image, 0, 0, width, height);
  const { data } = context.getImageData(0, 0, width, height);
  const grey = Array.from({ length: width * height }, (_, i) => data[i * 4]);
  const sorted = [...grey].sort((a, b) => a - b);
  const middle = (sorted[Math.floor(sorted.length * 0.05)] + sorted[Math.floor(sorted.length * 0.95)]) / 2;

  // The first and last row or column that is at least half as bright as the brightest one.
  const span = (counts: number[]): [number, number] => {
    const enough = Math.max(...counts) / 2;
    return [counts.findIndex(c => c >= enough), counts.length - [...counts].reverse().findIndex(c => c >= enough)];
  };
  const [left, right] = span(Array.from({ length: width }, (_, x) =>
    grey.filter((v, i) => i % width === x && v > middle).length));
  const [top, bottom] = span(Array.from({ length: height }, (_, y) =>
    grey.slice(y * width + left, y * width + right).filter(v => v > middle).length));

  const scale = image.width / width;
  return { left: left * scale, top: top * scale, width: (right - left) * scale, height: (bottom - top) * scale };
};

/** A full-width slice of the receipt, enlarged. */
const closeUp = (image: HTMLCanvasElement, paper: { left: number; width: number }, y: number, height: number) => {
  const strip = platform.createCanvas(1200, Math.round((height / paper.width) * 1200));
  const context = strip.getContext('2d');
  if (!context) throw new Error('Canvas is not available.');
  context.drawImage(image, paper.left, y, paper.width, height, 0, 0, strip.width, strip.height);
  return strip;
};

// Lines that state what was paid. Subtotal, tax and change are not it.
const PAID_LINE = /amount|t\s*o\s*t\s*a\s*l|paid|debit|credit|visa|master\s?card|amex|discover/i;
const NOT_PAID_LINE = /sub|tax|change|savings|discount|cash\s*back/i;

/**
 * Large or spaced-out total lines, and small print like the date, can read badly
 * in the whole photo. Close-up strips usually read them cleanly. Returns the
 * lines that give whichever of the two is missing.
 */
const readMissingLines = async (
  image: HTMLCanvasElement, worker: Worker, text: string, needTotal: boolean, needDate: boolean
): Promise<string[]> => {
  const paper = paperBounds(image);
  const height = paper.width * 0.3;
  const all: number[] = [];
  for (let y = paper.top; y < image.height && all.length < 24; y += height / 2) all.push(y);
  // Totals are rarely near the top, so start a third of the way down, then work
  // back up: on a receipt with a long footer the total sits higher.
  const lower = all.filter(y => y >= image.height * 0.35);
  const upper = all.filter(y => y < image.height * 0.35).reverse();

  const found: string[] = [];
  for (const y of [...lower, ...upper]) {
    if (!needTotal && !needDate) break;
    if (!needDate && y < image.height * 0.15) break;
    const { data } = await worker.recognize(platform.toOcrInput(closeUp(image, paper, y, Math.min(height, image.height - y))));
    const lines = data.text.split('\n');
    if (needTotal) {
      const paid = lines.filter(l =>
        PAID_LINE.test(l) && !NOT_PAID_LINE.test(l) && parseReceipt(l).total !== undefined);
      found.push(...paid);
      // Not just any payment line: with a split payment, each one is only a part.
      needTotal = parseReceipt([text, ...found].join('\n')).total === undefined;
    }
    if (needDate) {
      const dated = lines.find(l => parseReceipt(l).date !== undefined);
      if (dated) found.push(dated);
      needDate = !dated;
    }
  }
  return found;
};

/**
 * Tesseract can skip the small address lines under a large logo. Reading the
 * top of the receipt again in close-up strips usually picks them up.
 */
const readAddressLine = async (image: HTMLCanvasElement, worker: Worker): Promise<string | undefined> => {
  const paper = paperBounds(image);
  const height = paper.width * 0.35;
  for (let i = 0; i < 5; i++) {
    const strip = closeUp(image, paper, paper.top + (i * height) / 2, height);
    const { data } = await worker.recognize(platform.toOcrInput(strip));
    const lines = data.text.split('\n').map(l => l.trim()).filter(Boolean);
    const city = cityLineIndex(lines);
    if (city >= 0) {
      return [lines[city - 1], lines[city]].filter((l, n) => n === 1 || (l && isStreetLine(l))).join('\n');
    }
  }
  return undefined;
};

/**
 * Phone photos of long receipts are often sideways, and Tesseract only reads
 * upright text, so turn the image until it reads well and keep the best try.
 */
export const readReceiptText = async (file: Blob): Promise<string> => {
  const [full, cropped, worker] = await Promise.all([prepareImage(file), cropToPaper(file), getWorker()]);
  const image = cropped || full;
  let best = { text: '', confidence: -1 };
  let bestHasPrices = false;
  let upright = image;
  let turn = 0;
  for (const degrees of [0, 270, 90, 180]) {
    const turned = degrees === 0 ? image : rotate(image, degrees);
    const { data } = await worker.recognize(platform.toOcrInput(turned));
    const priced = hasPrices(data.text);
    // A read with prices beats one without, whatever their scores.
    if (priced === bestHasPrices ? data.confidence > best.confidence : priced) {
      best = data;
      bestHasPrices = priced;
      upright = turned;
      turn = degrees;
    }
    if (bestHasPrices && best.confidence >= READABLE) break;
  }
  let text = best.text;
  // A total nothing else agrees with gets a second opinion from the whole photo.
  if (cropped && !parseReceipt(text).totalConfirmed) {
    const { data } = await worker.recognize(platform.toOcrInput(turn ? rotate(full, turn) : full));
    text = `${text}\n${data.text}`;
  }
  const receipt = parseReceipt(text);
  if (receipt.total === undefined || !receipt.date) {
    const lines = await readMissingLines(upright, worker, text, receipt.total === undefined, !receipt.date);
    if (lines.length > 0) text = [text, ...lines].join('\n');
  }
  // Added at the end, where the location rules also look.
  if (!findAddress(text)) {
    const address = await readAddressLine(upright, worker);
    if (address) text = `${text}\n${address}`;
  }
  return text;
};
