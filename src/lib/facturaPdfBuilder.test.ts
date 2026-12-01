import { MAX_DOCUMENT_BYTES, validateDocumentBytes } from './facturaDocumento';
import { buildPdfFromJpegs, inspectJpeg } from './facturaPdfBuilder';

function makeExifSegment(orientation: number, littleEndian: boolean): number[] {
  const u16 = (v: number) => (littleEndian ? [v & 0xff, (v >> 8) & 0xff] : [(v >> 8) & 0xff, v & 0xff]);
  const u32 = (v: number) =>
    littleEndian
      ? [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >> 24) & 0xff]
      : [(v >> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];

  const tiff = [
    ...(littleEndian ? [0x49, 0x49] : [0x4d, 0x4d]),
    ...u16(42),
    ...u32(8),
    ...u16(1), // 1 IFD0 entry
    ...u16(0x0112), // Orientation tag
    ...u16(3), // SHORT
    ...u32(1),
    ...u16(orientation),
    0x00,
    0x00,
  ];
  const payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
  const len = payload.length + 2;
  return [0xff, 0xe1, (len >> 8) & 0xff, len & 0xff, ...payload];
}

function makeJpeg(opts: {
  width?: number;
  height?: number;
  components?: number;
  orientation?: number;
  littleEndian?: boolean;
  extraPayloadBytes?: number;
} = {}): Uint8Array {
  const width = opts.width ?? 1000;
  const height = opts.height ?? 1500;
  const components = opts.components ?? 3;
  const sofLen = 8 + components * 3;
  const compSpecs = Array.from({ length: components }, (_, idx) => [idx + 1, 0x11, 0x00]).flat();
  const sof = [
    0xff,
    0xc0,
    (sofLen >> 8) & 0xff,
    sofLen & 0xff,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    components,
    ...compSpecs,
  ];
  const exif = opts.orientation !== undefined ? makeExifSegment(opts.orientation, opts.littleEndian ?? true) : [];
  const padding = opts.extraPayloadBytes ? new Array<number>(opts.extraPayloadBytes).fill(0) : [];
  return new Uint8Array([0xff, 0xd8, ...exif, ...sof, ...padding, 0xff, 0xd9]);
}

function ascii(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}

describe('facturaPdfBuilder', () => {
  describe('inspectJpeg', () => {
    it('reads width, height and color space from JPEG SOF0', () => {
      expect(inspectJpeg(makeJpeg({ width: 800, height: 1200, components: 3 }))).toEqual({
        width: 800,
        height: 1200,
        colorSpace: '/DeviceRGB',
        orientation: 1,
      });
      expect(inspectJpeg(makeJpeg({ width: 640, height: 480, components: 1 }))).toEqual({
        width: 640,
        height: 480,
        colorSpace: '/DeviceGray',
        orientation: 1,
      });
    });

    it.each([
      [3, true],
      [6, true],
      [8, false],
      [6, false],
    ] as const)('reads EXIF orientation %s (littleEndian=%s)', (orientation, littleEndian) => {
      const info = inspectJpeg(makeJpeg({ orientation, littleEndian }));
      expect(info?.orientation).toBe(orientation);
    });

    it('returns null for non-JPEG or malformed bytes', () => {
      expect(inspectJpeg(new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBeNull();
      expect(inspectJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBeNull();
    });
  });

  describe('buildPdfFromJpegs', () => {
    it('builds a valid multi-page PDF with exact xref offsets and rotated dimensions', () => {
      const p1 = makeJpeg({ width: 1000, height: 1500, orientation: 1 });
      const p2 = makeJpeg({ width: 2000, height: 1000, orientation: 6 }); // rotated 90° -> portrait
      const p3 = makeJpeg({ width: 1200, height: 800, orientation: 3 });

      const built = buildPdfFromJpegs([p1, p2, p3]);
      expect(built.ok).toBe(true);
      if (!built.ok) return;

      expect(validateDocumentBytes(built.bytes)).toEqual({ ok: true, mime: 'application/pdf', extension: 'pdf' });
      const text = ascii(built.bytes);
      expect(text).toContain('/Type /Pages /Count 3 /Kids [3 0 R 6 0 R 9 0 R]');
      expect(text).toContain('/MediaBox [0 0 595 893]');
      expect(text).toContain('/MediaBox [0 0 595 1190]');
      expect(text).toContain('q 0 -1190 595 0 0 1190 cm /Im0 Do Q');
      expect(text).toContain('q -595 0 0 -397 595 397 cm /Im0 Do Q');
      expect(text).toContain('%%EOF\n');

      // Verify every xref offset points directly to its `N 0 obj` header.
      const xrefMatch = /xref\n0 12\n([\s\S]*?)trailer/.exec(text);
      expect(xrefMatch).not.toBeNull();
      const lines = (xrefMatch?.[1] ?? '').trim().split('\n');
      expect(lines).toHaveLength(12);
      for (let obj = 1; obj <= 11; obj += 1) {
        const offset = Number(lines[obj].slice(0, 10));
        expect(text.slice(offset, offset + `${obj} 0 obj`.length)).toBe(`${obj} 0 obj`);
      }
    });

    it('rejects empty inputs and invalid JPEGs', () => {
      expect(buildPdfFromJpegs([])).toMatchObject({ ok: false });
      expect(buildPdfFromJpegs([new Uint8Array([1, 2, 3, 4])])).toMatchObject({ ok: false });
    });

    it('rejects combined PDFs exceeding the 10 MB limit', () => {
      const halfLimit = makeJpeg({ extraPayloadBytes: Math.floor(MAX_DOCUMENT_BYTES / 2) + 512 });
      const result = buildPdfFromJpegs([halfLimit, halfLimit]);
      expect(result).toEqual({
        ok: false,
        error: 'Las hojas juntas superan el límite de 10 MB. Quita alguna foto o usa imágenes más livianas.',
      });
    });
  });
});
