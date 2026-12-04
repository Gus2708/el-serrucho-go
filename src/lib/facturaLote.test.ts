import type { EditorController } from './facturaEditorController';
import type { PaginaDocumento } from './facturaPaginasPdf';
import { agruparLote, crearLote, type CrearLoteDeps } from './facturaLote';

const hoja = (nombre: string): PaginaDocumento => ({ bytes: new Uint8Array([1]), nombre });

describe('agruparLote', () => {
  it('makes one group per invoice and one for all delivery notes, in upload order', () => {
    const grupos = agruparLote([
      { pagina: hoja('a'), esFactura: true },
      { pagina: hoja('b'), esFactura: false },
      { pagina: hoja('c'), esFactura: false },
      { pagina: hoja('d'), esFactura: true },
    ]);

    expect(grupos.map(g => [g.tipo, g.paginas.map(p => p.nombre)])).toEqual([
      ['factura', ['a']],
      ['factura', ['d']],
      ['notas', ['b', 'c']],
    ]);
  });

  it('makes no notes group when every photo is an invoice', () => {
    expect(agruparLote([{ pagina: hoja('a'), esFactura: true }]).map(g => g.tipo)).toEqual(['factura']);
  });
});

describe('crearLote', () => {
  function deps(failures: { attach?: string; save?: string } = {}) {
    const events: string[] = [];
    let ids = 0;
    const value: CrearLoteDeps = {
      newId: () => `id-${(ids += 1)}`,
      combinar: async paginas => ({ ok: true, bytes: new Uint8Array([1]), nombre: paginas.map(p => p.nombre).join('+') }),
      abrir: async facturaId => {
        let nombre = '';
        return {
          attach: async (_bytes: Uint8Array, value: string) => {
            nombre = value;
            events.push(`attach ${facturaId} ${value}`);
            return value === failures.attach ? { status: 'invalid', message: 'x' } : { status: 'attached' };
          },
          save: async () => {
            events.push(`save ${facturaId}`);
            return { status: nombre === failures.save ? 'failed' : 'saved' };
          },
          close: async () => {
            events.push(`close ${facturaId}`);
          },
        } as unknown as EditorController;
      },
    };
    return { value, events };
  }

  const grupos = agruparLote([
    { pagina: hoja('f'), esFactura: true },
    { pagina: hoja('n1'), esFactura: false },
    { pagina: hoja('n2'), esFactura: false },
  ]);

  it('attaches, saves and closes one invoice per group', async () => {
    const { value, events } = deps();

    await expect(crearLote(value, grupos)).resolves.toEqual({ creadas: 2, fallidas: [] });
    expect(events).toEqual([
      'attach id-1 f', 'save id-1', 'close id-1',
      'attach id-2 n1+n2', 'save id-2', 'close id-2',
    ]);
  });

  it('keeps going after a failure and names what was not saved', async () => {
    const { value, events } = deps({ attach: 'f' });

    await expect(crearLote(value, grupos)).resolves.toEqual({ creadas: 1, fallidas: [grupos[0]] });
    expect(events).not.toContain('save id-1');
    expect(events).toContain('close id-1');
  });

  it('reports a group whose save did not reach the server', async () => {
    const { value } = deps({ save: 'n1+n2' });

    await expect(crearLote(value, grupos)).resolves.toEqual({ creadas: 1, fallidas: [grupos[1]] });
  });
});
