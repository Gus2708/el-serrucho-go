import { Platform } from 'react-native';
import { decode, encode } from 'base64-arraybuffer';
import { MAX_DOCUMENT_BYTES, detectDocumentMime, type FacturaMime } from './facturaDocumento';
import { buildPdfFromJpegs } from './facturaPdfBuilder';

export interface PaginaDocumento {
  readonly bytes: Uint8Array;
  readonly nombre: string;
}

export type ResultadoCombinar =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly nombre: string }
  | { readonly ok: false; readonly error: string };

const WEB_MAX_DIMENSION = 2400;
const WEB_JPEG_QUALITY = 0.85;
const WEB_REENCODE_THRESHOLD = 8 * 1024 * 1024;

function isImageMime(mime: FacturaMime | null): mime is 'image/jpeg' | 'image/png' | 'image/webp' {
  return mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp';
}

function bytesToExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

async function normalizeImageOnWeb(bytes: Uint8Array, mime: string): Promise<Uint8Array | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined' || typeof URL === 'undefined') {
    return null;
  }
  const blob = new Blob([bytesToExactArrayBuffer(bytes)], { type: mime });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('image_load_failed'));
      el.src = objectUrl;
    });
    const maxDim = Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height);
    if (maxDim <= 0) return null;
    const scale = maxDim > WEB_MAX_DIMENSION ? WEB_MAX_DIMENSION / maxDim : 1;
    const targetW = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
    const targetH = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const outBlob = await new Promise<Blob | null>(resolve => {
      canvas.toBlob(result => resolve(result), 'image/jpeg', WEB_JPEG_QUALITY);
    });
    if (!outBlob) return null;
    return new Uint8Array(await outBlob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function combineWithExpoPrint(paginas: readonly PaginaDocumento[], mimes: readonly FacturaMime[]): Promise<ResultadoCombinar> {
  const Print = await import('expo-print');
  const FileSystem = await import('expo-file-system');
  const imgTags = paginas
    .map((pagina, idx) => {
      const base64 = encode(bytesToExactArrayBuffer(pagina.bytes));
      return `<div class="page"><img src="data:${mimes[idx]};base64,${base64}" /></div>`;
    })
    .join('');
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8" /><style>
    @page { size: A4 portrait; margin: 0; }
    html, body { margin: 0; padding: 0; background: #fff; }
    .page { width: 100vw; height: 100vh; display: flex; align-items: center; justify-content: center; page-break-after: always; }
    .page:last-child { page-break-after: auto; }
    img { max-width: 100%; max-height: 100%; object-fit: contain; }
  </style></head><body>${imgTags}</body></html>`;

  const result = await Print.printToFileAsync({ html });
  try {
    const base64Pdf = await FileSystem.readAsStringAsync(result.uri, { encoding: FileSystem.EncodingType.Base64 });
    const bytes = new Uint8Array(decode(base64Pdf));
    if (bytes.length > MAX_DOCUMENT_BYTES) {
      return { ok: false, error: 'Las hojas juntas superan el límite de 10 MB. Quita alguna foto o usa imágenes más livianas.' };
    }
    return { ok: true, bytes, nombre: `factura-${paginas.length}-hojas.pdf` };
  } finally {
    try {
      await FileSystem.deleteAsync(result.uri, { idempotent: true });
    } catch {
      // Best-effort cleanup of temp PDF.
    }
  }
}

/**
 * Combines 1+ invoice page images into a single PDF under 10 MB.
 * A single page is returned untouched; 2+ JPEGs are wrapped directly with zero re-encoding.
 */
export async function combinarPaginasEnPdf(paginas: readonly PaginaDocumento[]): Promise<ResultadoCombinar> {
  if (paginas.length === 0) {
    return { ok: false, error: 'No hay hojas para combinar.' };
  }
  if (paginas.length === 1) {
    if (paginas[0].bytes.length > MAX_DOCUMENT_BYTES) {
      return { ok: false, error: 'El archivo supera el límite de 10 MB' };
    }
    return { ok: true, bytes: paginas[0].bytes, nombre: paginas[0].nombre };
  }

  const mimes: Array<'image/jpeg' | 'image/png' | 'image/webp'> = [];
  let totalBytes = 0;
  for (const pagina of paginas) {
    const mime = detectDocumentMime(pagina.bytes);
    if (!isImageMime(mime)) {
      return {
        ok: false,
        error: 'Solo se pueden combinar fotos (JPG, PNG o WebP). Si ya tienes un PDF con varias hojas, súbelo directamente.',
      };
    }
    mimes.push(mime);
    totalBytes += pagina.bytes.length;
  }

  const allJpeg = mimes.every(m => m === 'image/jpeg');
  if (Platform.OS === 'web') {
    const needsCanvas = !allJpeg || totalBytes > WEB_REENCODE_THRESHOLD;
    if (needsCanvas) {
      const normalized: Uint8Array[] = [];
      for (let i = 0; i < paginas.length; i += 1) {
        const converted = await normalizeImageOnWeb(paginas[i].bytes, mimes[i]);
        if (!converted) {
          if (mimes[i] === 'image/jpeg') normalized.push(paginas[i].bytes);
          else return { ok: false, error: 'No se pudieron procesar todas las imágenes en este navegador.' };
        } else {
          normalized.push(converted);
        }
      }
      const built = buildPdfFromJpegs(normalized);
      return built.ok ? { ok: true, bytes: built.bytes, nombre: `factura-${paginas.length}-hojas.pdf` } : built;
    }
    const built = buildPdfFromJpegs(paginas.map(p => p.bytes));
    return built.ok ? { ok: true, bytes: built.bytes, nombre: `factura-${paginas.length}-hojas.pdf` } : built;
  }

  if (allJpeg) {
    const built = buildPdfFromJpegs(paginas.map(p => p.bytes));
    return built.ok ? { ok: true, bytes: built.bytes, nombre: `factura-${paginas.length}-hojas.pdf` } : built;
  }

  return combineWithExpoPrint(paginas, mimes);
}
