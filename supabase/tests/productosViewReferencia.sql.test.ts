import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

// Proves the migration on an isolated PGlite engine against the live view definitions captured on 2026-11-28
// (SQL editor). It does not prove production grants or data.

jest.setTimeout(120_000);

const MIGRATIONS_DIR = join(__dirname, '..', 'migrations');

const PRE_STATE = `
create role authenticated nologin;
create table public.productos (
  codigo_interno text primary key, descripcion text, unidad text, codigo_barras text,
  costo numeric, precio_venta numeric, existencia numeric, actualizado_en timestamptz,
  referencia text not null default ''
);
create view public.productos_view with (security_invoker = true) as
  select codigo_interno, descripcion, unidad, codigo_barras, costo, precio_venta, existencia, actualizado_en,
    descripcion ~ '^[.\\s]+$'::text or length(trim(both from descripcion)) <= 2 or descripcion is null or descripcion = ''::text as es_placeholder
  from public.productos;
create view public.productos_margen_negativo_view with (security_invoker = true) as
  select codigo_interno, descripcion, unidad, codigo_barras, costo, precio_venta, existencia, actualizado_en, es_placeholder
  from public.productos_view
  where precio_venta > 0::numeric and costo > (precio_venta / 1.16);
grant select on public.productos, public.productos_view, public.productos_margen_negativo_view to authenticated;
insert into public.productos (codigo_interno, descripcion, costo, precio_venta, referencia) values
  ('A', 'DESAGUE DE PISO', 5, 1, 'A367-SD-10DR'), ('B', '...', 1, 5, ''), ('C', '  x ', 1, 5, ''), ('D', null, 1, 5, ''), ('E', 'sssss', 1, 5, ''), ('F', '. . .', 1, 5, '');
`;

const LEGACY_COLUMNS = ['codigo_interno', 'descripcion', 'unidad', 'codigo_barras', 'costo', 'precio_venta', 'existencia', 'actualizado_en', 'es_placeholder'];

const columns = async (db: PGlite, view: string) =>
  (await db.query(`select * from public.${view} limit 0`)).fields.map(field => field.name);
const placeholders = async (db: PGlite) =>
  (await db.query('select codigo_interno, es_placeholder from public.productos_view order by 1')).rows;

describe('productos_view exposes referencia', () => {
  let db: PGlite;
  let before: unknown;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(PRE_STATE);
    before = await placeholders(db);
    const file = readdirSync(MIGRATIONS_DIR).find(name => name.endsWith('_productos_view_referencia.sql'));
    if (!file) throw new Error('Migration not found');
    await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
  });

  afterAll(() => db.close());

  it('appends referencia as the last column and leaves the margin view alone', async () => {
    expect(await columns(db, 'productos_view')).toEqual([...LEGACY_COLUMNS, 'referencia']);
    expect(await columns(db, 'productos_margen_negativo_view')).toEqual(LEGACY_COLUMNS);
    const { rows } = await db.query("select referencia from public.productos_view where codigo_interno = 'A'");
    expect(rows).toEqual([{ referencia: 'A367-SD-10DR' }]);
  });

  it('computes es_placeholder as before', async () => {
    expect(await placeholders(db)).toEqual(before);
  });

  it('keeps security_invoker and the existing grant', async () => {
    const { rows } = await db.query(
      "select reloptions, has_table_privilege('authenticated', oid, 'select') as granted from pg_class where oid = 'public.productos_view'::regclass",
    );
    expect(rows).toEqual([{ reloptions: ['security_invoker=true'], granted: true }]);
  });
});
