import { conDescripcionDeCatalogo } from './useBorradores';
import { supabase } from '../lib/supabase';
import type { CompraDraftItem } from './useCompra';

jest.mock('../lib/supabase', () => ({ supabase: { from: jest.fn() } }));

const base: CompraDraftItem = { codigo_producto: '02005', descripcion: 'STUCOMIX GRIS 10KG (leido)', cantidad: 1, costo: 1, precio: 2, referencia: null, es_nuevo: false };

function catalogo(result: { data: unknown; error: unknown }): jest.Mock {
  const inFn = jest.fn(async () => result);
  jest.mocked(supabase.from).mockReturnValue({ select: () => ({ in: inFn }) } as never);
  return inFn;
}

describe('conDescripcionDeCatalogo', () => {
  beforeEach(() => jest.clearAllMocks());

  it('replaces scanned descriptions of existing products with the saved ones and keeps new products', async () => {
    const inFn = catalogo({ data: [{ codigo_interno: '02005', descripcion: 'STUCOMIX GRIS 10KG MIXER' }], error: null });
    const nuevo = { ...base, codigo_producto: '0742832422208', descripcion: 'MASILLA ILOFIBRA', es_nuevo: true };
    const result = await conDescripcionDeCatalogo([base, nuevo]);
    expect(inFn).toHaveBeenCalledWith('codigo_interno', ['02005']);
    expect(result.map(item => item.descripcion)).toEqual(['STUCOMIX GRIS 10KG MIXER', 'MASILLA ILOFIBRA']);
  });

  it('opens the draft as stored when the catalog cannot be read', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    catalogo({ data: null, error: { message: 'offline' } });
    expect(await conDescripcionDeCatalogo([base])).toEqual([base]);
  });

  it('does not query the catalog when every product is new', async () => {
    expect(await conDescripcionDeCatalogo([{ ...base, es_nuevo: true }])).toHaveLength(1);
    expect(supabase.from).not.toHaveBeenCalled();
  });
});
