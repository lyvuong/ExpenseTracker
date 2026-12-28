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

export const readReceiptText = async (file: Blob): Promise<string> => {
  const [image, worker] = await Promise.all([prepareImage(file), getWorker()]);
  const { data } = await worker.recognize(image);
  return data.text;
};
