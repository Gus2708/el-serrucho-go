import type { EditorController } from './facturaEditorController';
import type { PaginaDocumento, ResultadoCombinar } from './facturaPaginasPdf';

/** Batch upload: each fiscal invoice becomes its own record; all delivery notes share one. */

export interface HojaLote {
  readonly pagina: PaginaDocumento;
  readonly esFactura: boolean;
}

export interface GrupoLote {
  readonly tipo: 'factura' | 'notas';
  readonly paginas: readonly PaginaDocumento[];
}

export interface CrearLoteDeps {
  readonly newId: () => string;
  readonly combinar: (paginas: readonly PaginaDocumento[]) => Promise<ResultadoCombinar>;
  /** Opens a controller for a brand new invoice. */
  readonly abrir: (facturaId: string) => Promise<EditorController>;
}

export interface ResultadoLote {
  readonly creadas: number;
  /** Groups that were not saved on the server. */
  readonly fallidas: readonly GrupoLote[];
}

export function agruparLote(hojas: readonly HojaLote[]): GrupoLote[] {
  const facturas: GrupoLote[] = hojas
    .filter(hoja => hoja.esFactura)
    .map(hoja => ({ tipo: 'factura', paginas: [hoja.pagina] }));
  const notas = hojas.filter(hoja => !hoja.esFactura).map(hoja => hoja.pagina);
  return notas.length > 0 ? [...facturas, { tipo: 'notas', paginas: notas }] : facturas;
}

async function crearGrupo(deps: CrearLoteDeps, grupo: GrupoLote): Promise<boolean> {
  const documento = await deps.combinar(grupo.paginas);
  if (!documento.ok) return false;

  const controller = await deps.abrir(deps.newId());
  try {
    const adjunto = await controller.attach(documento.bytes, documento.nombre);
    if (adjunto.status !== 'attached') return false;
    return (await controller.save()).status === 'saved';
  } finally {
    // Closing keeps anything unsaved as a local draft the user can reopen.
    await controller.close();
  }
}

/** Creates the groups one at a time; a failed group never stops the rest. */
export async function crearLote(deps: CrearLoteDeps, grupos: readonly GrupoLote[]): Promise<ResultadoLote> {
  const fallidas: GrupoLote[] = [];
  for (const grupo of grupos) {
    const creada = await crearGrupo(deps, grupo).catch(() => false);
    if (!creada) fallidas.push(grupo);
  }
  return { creadas: grupos.length - fallidas.length, fallidas };
}
