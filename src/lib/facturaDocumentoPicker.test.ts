import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import * as Crypto from 'expo-crypto';
import { MAX_DOCUMENT_BYTES, validateDocumentBytes } from './facturaDocumento';
import { reportFacturaThrown } from './facturaTelemetry';
import { newUuid, pickFacturaDocument, pickFacturaImages, readPhotoBytes, sha256Hex } from './facturaDocumentoPicker';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-file-system', () => ({
  readAsStringAsync: jest.fn(),
  EncodingType: { Base64: 'base64' },
}));
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digest: jest.fn(),
  randomUUID: jest.fn(),
}));
jest.mock('./facturaTelemetry', () => ({ reportFacturaThrown: jest.fn() }));

const getDocumentAsync = DocumentPicker.getDocumentAsync as jest.Mock;
const readAsStringAsync = FileSystem.readAsStringAsync as jest.Mock;
const PDF_BASE64 = 'JVBERi0x'; // "%PDF-1"
const PDF_BYTES = [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31];

beforeEach(() => {
  jest.clearAllMocks();
  readAsStringAsync.mockResolvedValue(PDF_BASE64);
});

describe('pickFacturaDocument', () => {
  it('returns null when the user cancels and reads nothing', async () => {
    getDocumentAsync.mockResolvedValue({ canceled: true, assets: null });

    await expect(pickFacturaDocument()).resolves.toBeNull();
    expect(readAsStringAsync).not.toHaveBeenCalled();
  });

  it('reads a PDF into bytes and keeps the picked file name', async () => {
    getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///cache/factura.pdf', name: 'factura.pdf', size: 6 }],
    });

    const result = await pickFacturaDocument();

    expect(result).toEqual({ ok: true, bytes: new Uint8Array(PDF_BYTES), nombre: 'factura.pdf' });
    expect(readAsStringAsync).toHaveBeenCalledWith('file:///cache/factura.pdf', { encoding: 'base64' });
  });

  it('rejects an oversized asset before reading it', async () => {
    getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///cache/grande.pdf', name: 'grande.pdf', size: MAX_DOCUMENT_BYTES + 1 }],
    });

    await expect(pickFacturaDocument()).resolves.toEqual({
      ok: false,
      error: 'El archivo supera el límite de 10 MB',
    });
    expect(readAsStringAsync).not.toHaveBeenCalled();
  });

  it('combines multiple selected JPEGs into a multi-page PDF', async () => {
    const jpegBase64 = Buffer.from([
      0xff, 0xd8,
      0xff, 0xc0, 0x00, 0x11, 0x08, 0x04, 0x00, 0x03, 0x00, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
      0xff, 0xd9,
    ]).toString('base64');
    readAsStringAsync.mockResolvedValueOnce(jpegBase64).mockResolvedValueOnce(jpegBase64);
    getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [
        { uri: 'file:///cache/hoja1.jpg', name: 'hoja1.jpg', size: 23 },
        { uri: 'file:///cache/hoja2.jpg', name: 'hoja2.jpg', size: 23 },
      ],
    });

    const result = await pickFacturaDocument();
    expect(result?.ok).toBe(true);
    if (!result || !result.ok) return;
    expect(result.nombre).toBe('factura-2-hojas.pdf');
    expect(result.paginas).toHaveLength(2);
    expect(validateDocumentBytes(result.bytes)).toEqual({ ok: true, mime: 'application/pdf', extension: 'pdf' });
  });

  it('rejects mixing a PDF when multiple files are selected', async () => {
    getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [
        { uri: 'file:///cache/a.pdf', name: 'a.pdf', size: 6 },
        { uri: 'file:///cache/b.pdf', name: 'b.pdf', size: 6 },
      ],
    });

    await expect(pickFacturaDocument()).resolves.toEqual({
      ok: false,
      error: 'Solo se pueden combinar fotos (JPG, PNG o WebP). Si ya tienes un PDF con varias hojas, súbelo directamente.',
    });
  });

  it('reports and rethrows a picker failure', async () => {
    const failure = new Error('picker exploded');
    getDocumentAsync.mockRejectedValue(failure);

    await expect(pickFacturaDocument()).rejects.toBe(failure);
    expect(reportFacturaThrown).toHaveBeenCalledWith('pick_document', failure);
  });
});

describe('pickFacturaImages', () => {
  it('reads selected images and rejects PDFs', async () => {
    const jpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64');
    readAsStringAsync.mockResolvedValueOnce(jpegBase64);
    getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///cache/h2.jpg', name: 'h2.jpg', size: 4 }],
    });
    const okRes = await pickFacturaImages();
    expect(okRes).toEqual({
      ok: true,
      paginas: [{ bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), nombre: 'h2.jpg' }],
    });

    readAsStringAsync.mockResolvedValueOnce(PDF_BASE64);
    getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///cache/doc.pdf', name: 'doc.pdf', size: 6 }],
    });
    await expect(pickFacturaImages()).resolves.toEqual({
      ok: false,
      error: 'Solo puedes agregar imágenes (JPG, PNG o WebP) como hojas adicionales.',
    });
  });
});

describe('readPhotoBytes', () => {
  it('decodes the base64 content of a local photo uri', async () => {
    const bytes = await readPhotoBytes('file:///cache/photo.jpg');

    expect(bytes).toEqual(new Uint8Array(PDF_BYTES));
    expect(readAsStringAsync).toHaveBeenCalledWith('file:///cache/photo.jpg', { encoding: 'base64' });
  });

  it('propagates a read failure to the caller', async () => {
    const failure = new Error('read failed');
    readAsStringAsync.mockRejectedValue(failure);

    await expect(readPhotoBytes('file:///cache/photo.jpg')).rejects.toBe(failure);
  });
});

describe('hash and uuid adapters', () => {
  it('hashes bytes to lowercase hex through SHA-256', async () => {
    (Crypto.digest as jest.Mock).mockResolvedValue(new Uint8Array([0x00, 0xab, 0xff]).buffer);
    const input = new Uint8Array([1, 2, 3]);

    await expect(sha256Hex(input)).resolves.toBe('00abff');
    expect(Crypto.digest).toHaveBeenCalledWith('SHA-256', input);
  });

  it('delegates uuid creation to expo-crypto', () => {
    (Crypto.randomUUID as jest.Mock).mockReturnValue('c0000000-0000-4000-8000-000000000001');

    expect(newUuid()).toBe('c0000000-0000-4000-8000-000000000001');
  });
});
