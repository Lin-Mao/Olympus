// Parse only the file chosen in the native picker, off Electron's UI thread.
import { workerData, parentPort } from 'node:worker_threads';
import { readFile } from 'node:fs/promises';
import { extractText } from 'unpdf';

const { text } = await extractText(await readFile(workerData), { mergePages: true });
if (!text.trim()) throw new Error('No selectable text found. Scanned pages need OCR first.');
if (Buffer.byteLength(text) > 1024 * 1024) throw new Error('Too much text. Import a shorter excerpt.');
parentPort.postMessage(text.trim());
