import { MAX_DOCUMENT_BYTES } from './facturaDocumento';

export type JpegOrientation = 1 | 3 | 6 | 8;

export interface JpegInfo {
  readonly width: number;
  readonly height: number;
  readonly colorSpace: '/DeviceGray' | '/DeviceRGB' | '/DeviceCMYK';
  readonly orientation: JpegOrientation;
}

const A4_WIDTH_PT = 595;

function readU16(bytes: Uint8Array, offset: number, littleEndian = false): number {
  return littleEndian
    ? bytes[offset] | (bytes[offset + 1] << 8)
    : (bytes[offset] << 8) | bytes[offset + 1];
}

function readU32(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
  if (littleEndian) {
    return (
      (bytes[offset] |
        (bytes[offset + 1] << 8) |
        (bytes[offset + 2] << 16) |
        (bytes[offset + 3] << 24)) >>>
      0
    );
  }
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function parseExifOrientation(bytes: Uint8Array, tiffStart: number, end: number): JpegOrientation {
  if (tiffStart + 8 > end) return 1;
  const le = bytes[tiffStart] === 0x49 && bytes[tiffStart + 1] === 0x49;
  const be = bytes[tiffStart] === 0x4d && bytes[tiffStart + 1] === 0x4d;
  if (!le && !be) return 1;
  if (readU16(bytes, tiffStart + 2, le) !== 42) return 1;
  const ifd0Offset = readU32(bytes, tiffStart + 4, le);
  const ifdStart = tiffStart + ifd0Offset;
  if (ifdStart + 2 > end) return 1;
  const entries = readU16(bytes, ifdStart, le);
  for (let i = 0; i < entries; i += 1) {
    const entry = ifdStart + 2 + i * 12;
    if (entry + 12 > end) break;
    if (readU16(bytes, entry, le) === 0x0112) {
      const value = readU16(bytes, entry + 8, le);
      return value === 3 || value === 6 || value === 8 ? value : 1;
    }
  }
  return 1;
}

function colorSpaceFor(components: number): JpegInfo['colorSpace'] | null {
  switch (components) {
    case 1: return '/DeviceGray';
    case 3: return '/DeviceRGB';
    case 4: return '/DeviceCMYK';
    default: return null;
  }
}

/** Reads dimensions, color space and EXIF orientation from raw JPEG bytes without decoding pixels. */
export function inspectJpeg(bytes: Uint8Array): JpegInfo | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let orientation: JpegOrientation = 1;
  let offset = 2;

  while (offset < bytes.length) {
    while (offset < bytes.length && bytes[offset] !== 0xff) offset += 1;
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.length) break;
    const marker = bytes[offset];
    offset += 1;

    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (offset + 2 > bytes.length) break;

    const length = readU16(bytes, offset);
    if (length < 2 || offset + length > bytes.length) break;

    if (
      marker === 0xe1 &&
      length >= 8 &&
      bytes[offset + 2] === 0x45 &&
      bytes[offset + 3] === 0x78 &&
      bytes[offset + 4] === 0x69 &&
      bytes[offset + 5] === 0x66 &&
      bytes[offset + 6] === 0x00 &&
      bytes[offset + 7] === 0x00
    ) {
      orientation = parseExifOrientation(bytes, offset + 8, offset + length);
    }

    if (marker >= 0xc0 && marker <= 0xc3) {
      if (offset + 8 > bytes.length) return null;
      const height = readU16(bytes, offset + 3);
      const width = readU16(bytes, offset + 5);
      const colorSpace = colorSpaceFor(bytes[offset + 7]);
      if (width <= 0 || height <= 0 || colorSpace === null) return null;
      return { width, height, colorSpace, orientation };
    }

    offset += length;
  }

  return null;
}

function asciiBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

function ctmFor(orientation: JpegOrientation, pageW: number, pageH: number): string {
  switch (orientation) {
    case 3: return `-${pageW} 0 0 -${pageH} ${pageW} ${pageH}`;
    case 6: return `0 -${pageH} ${pageW} 0 0 ${pageH}`;
    case 8: return `0 ${pageH} -${pageW} 0 ${pageW} 0`;
    default: return `${pageW} 0 0 ${pageH} 0 0`;
  }
}

/**
 * Wraps JPEG images into a valid multi-page PDF 1.4 document using direct `/DCTDecode` streams.
 * Pure TypeScript with zero DOM/Buffer/latin1 dependencies so it works identically on Hermes and Web.
 */
export function buildPdfFromJpegs(
  jpegs: readonly Uint8Array[],
): { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly error: string } {
  if (jpegs.length === 0) {
    return { ok: false, error: 'No hay hojas para armar el PDF.' };
  }

  const infos: JpegInfo[] = [];
  for (const jpeg of jpegs) {
    const info = inspectJpeg(jpeg);
    if (!info) return { ok: false, error: 'Una de las fotos JPG no tiene un formato válido.' };
    infos.push(info);
  }

  const chunks: Uint8Array[] = [];
  let position = 0;
  const push = (chunk: Uint8Array): void => {
    chunks.push(chunk);
    position += chunk.length;
  };
  const pushText = (text: string): void => push(asciiBytes(text));

  const totalObjects = 2 + jpegs.length * 3;
  const offsets = new Array<number>(totalObjects + 1).fill(0);

  // Header + binary comment marker.
  push(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  offsets[1] = position;
  pushText('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  const kids = jpegs.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  offsets[2] = position;
  pushText(`2 0 obj\n<< /Type /Pages /Count ${jpegs.length} /Kids [${kids}] >>\nendobj\n`);

  for (let i = 0; i < jpegs.length; i += 1) {
    const jpeg = jpegs[i];
    const info = infos[i];
    const rotated = info.orientation === 6 || info.orientation === 8;
    const displayW = rotated ? info.height : info.width;
    const displayH = rotated ? info.width : info.height;
    const pageW = A4_WIDTH_PT;
    const pageH = Math.max(1, Math.round((displayH * pageW) / displayW));

    const pageObj = 3 + i * 3;
    const imgObj = pageObj + 1;
    const contentObj = pageObj + 2;

    offsets[pageObj] = position;
    pushText(
      `${pageObj} 0 obj\n` +
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
        `/Resources << /XObject << /Im0 ${imgObj} 0 R >> >> /Contents ${contentObj} 0 R >>\n` +
        'endobj\n',
    );

    offsets[imgObj] = position;
    pushText(
      `${imgObj} 0 obj\n` +
        `<< /Type /XObject /Subtype /Image /Width ${info.width} /Height ${info.height} ` +
        `/ColorSpace ${info.colorSpace} /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\n` +
        'stream\n',
    );
    push(jpeg);
    pushText('\nendstream\nendobj\n');

    const streamBody = `q ${ctmFor(info.orientation, pageW, pageH)} cm /Im0 Do Q\n`;
    offsets[contentObj] = position;
    pushText(`${contentObj} 0 obj\n<< /Length ${streamBody.length} >>\nstream\n${streamBody}endstream\nendobj\n`);
  }

  const xrefOffset = position;
  pushText(`xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`);
  for (let obj = 1; obj <= totalObjects; obj += 1) {
    pushText(`${String(offsets[obj]).padStart(10, '0')} 00000 n \n`);
  }
  pushText(`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  if (position > MAX_DOCUMENT_BYTES) {
    return { ok: false, error: 'Las hojas juntas superan el límite de 10 MB. Quita alguna foto o usa imágenes más livianas.' };
  }

  const bytes = new Uint8Array(position);
  let cursor = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, cursor);
    cursor += chunk.length;
  }
  return { ok: true, bytes };
}
