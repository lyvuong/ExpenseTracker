// Reads the text off a receipt photo entirely in the browser with Tesseract.js.
// The image is never uploaded. The OCR engine and English language data are
// downloaded from a public CDN on first use, so the library is imported lazily
// to keep it out of the main bundle.
import type { Worker } from 'tesseract.js';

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

/** Greyscale at a size Tesseract handles well: big photos slow it down, tiny ones lose characters. */
const prepareImage = async (file: Blob): Promise<HTMLCanvasElement> => {
  const bitmap = await createImageBitmap(file);
  const longest = Math.max(bitmap.width, bitmap.height);
  const scale = longest > 2400 ? 2400 / longest : longest < 1200 ? 2 : 1;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas is not available.');
  context.fillStyle = '#fff'; // transparent screenshots would otherwise turn black
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.filter = 'grayscale(1) contrast(1.3)';
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
};

const rotate = (source: HTMLCanvasElement, degrees: number): HTMLCanvasElement => {
  const sideways = degrees % 180 !== 0;
  const canvas = document.createElement('canvas');
  canvas.width = sideways ? source.height : source.width;
  canvas.height = sideways ? source.width : source.height;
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

/**
 * Phone photos of long receipts are often sideways, and Tesseract only reads
 * upright text, so turn the image until it reads well and keep the best try.
 */
export const readReceiptText = async (file: Blob): Promise<string> => {
  const [image, worker] = await Promise.all([prepareImage(file), getWorker()]);
  let best = { text: '', confidence: -1 };
  for (const degrees of [0, 270, 90, 180]) {
    const { data } = await worker.recognize(degrees === 0 ? image : rotate(image, degrees));
    if (data.confidence > best.confidence) best = data;
    if (best.confidence >= READABLE) break;
  }
  return best.text;
};
