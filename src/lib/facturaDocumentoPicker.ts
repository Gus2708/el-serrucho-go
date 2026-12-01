import { Platform } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system';
import * as Crypto from 'expo-crypto';
import { decode } from 'base64-arraybuffer';
import { MAX_DOCUMENT_BYTES, bytesToHex, detectDocumentMime } from './facturaDocumento';
import { combinarPaginasEnPdf, type PaginaDocumento } from './facturaPaginasPdf';
import { reportFacturaThrown } from './facturaTelemetry';

/** Device-only adapters (system picker, file reads, hashing). Rules and limits live in facturaDocumento. */

export type PickResult =
  | { ok: true; bytes: Uint8Array; nombre: string; paginas?: readonly PaginaDocumento[] }
  | { ok: false; error: string };

export type PickImagesResult =
  | { ok: true; paginas: readonly PaginaDocumento[] }
  | { ok: false; error: string };

async function readWebBlob(asset: DocumentPicker.DocumentPickerAsset): Promise<Blob> {
  if (asset.file) return asset.file;
  const response = await fetch(asset.uri);
  return response.blob();
}

/** Reads a local file (native only) as bytes. Callers enforce MAX_DOCUMENT_BYTES on the result. */
export async function readPhotoBytes(uri: string): Promise<Uint8Array> {
  const base64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  return new Uint8Array(decode(base64));
}

async function readAssetBytes(asset: DocumentPicker.DocumentPickerAsset): Promise<Uint8Array> {
  if (Platform.OS === 'web') {
    const blob = await readWebBlob(asset);
    return new Uint8Array(await blob.arrayBuffer());
  }
  return readPhotoBytes(asset.uri);
}

/** Opens the system picker for one PDF or one/several images (combined into a multi-page PDF). Returns null when cancelled. */
export async function pickFacturaDocument(opciones?: { readonly soloImagenes?: boolean }): Promise<PickResult | null> {
  try {
    const result = await DocumentPicker.getDocumentAsync({
      type: opciones?.soloImagenes ? ['image/*'] : ['application/pdf', 'image/*'],
      copyToCacheDirectory: true,
      multiple: true,
      base64: false,
    });
    if (result.canceled || !result.assets || result.assets.length === 0) return null;

    if (result.assets.length === 1) {
      const asset = result.assets[0];
      if (asset.size !== undefined && asset.size > MAX_DOCUMENT_BYTES) {
        return { ok: false, error: 'El archivo supera el límite de 10 MB' };
      }
      return { ok: true, bytes: await readAssetBytes(asset), nombre: asset.name };
    }

    const paginas: PaginaDocumento[] = [];
    for (const asset of result.assets) {
      if (asset.size !== undefined && asset.size > MAX_DOCUMENT_BYTES) {
        return { ok: false, error: 'El archivo supera el límite de 10 MB' };
      }
      paginas.push({ bytes: await readAssetBytes(asset), nombre: asset.name });
    }
    const combinado = await combinarPaginasEnPdf(paginas);
    if (!combinado.ok) return { ok: false, error: combinado.error };
    return { ok: true, bytes: combinado.bytes, nombre: combinado.nombre, paginas };
  } catch (error) {
    reportFacturaThrown('pick_document', error);
    throw error;
  }
}

/** Opens the system picker for one or more image sheets to append to an existing invoice. */
export async function pickFacturaImages(): Promise<PickImagesResult | null> {
  try {
    const result = await DocumentPicker.getDocumentAsync({
      type: ['image/*'],
      copyToCacheDirectory: true,
      multiple: true,
      base64: false,
    });
    if (result.canceled || !result.assets || result.assets.length === 0) return null;

    const paginas: PaginaDocumento[] = [];
    for (const asset of result.assets) {
      if (asset.size !== undefined && asset.size > MAX_DOCUMENT_BYTES) {
        return { ok: false, error: 'El archivo supera el límite de 10 MB' };
      }
      const bytes = await readAssetBytes(asset);
      const mime = detectDocumentMime(bytes);
      if (mime !== 'image/jpeg' && mime !== 'image/png' && mime !== 'image/webp') {
        return { ok: false, error: 'Solo puedes agregar imágenes (JPG, PNG o WebP) como hojas adicionales.' };
      }
      paginas.push({ bytes, nombre: asset.name });
    }
    return { ok: true, paginas };
  } catch (error) {
    reportFacturaThrown('pick_document', error);
    throw error;
  }
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, bytes);
  return bytesToHex(digest);
}

export function newUuid(): string {
  return Crypto.randomUUID();
}
