import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

jest.setTimeout(120_000);
const root = join(__dirname, '..');
let db: PGlite;

function migration(): string {
  const name = readdirSync(join(root, 'migrations')).find(file => file.endsWith('_profit_hourly_range.sql'));
  return name ? readFileSync(join(root, 'migrations', name), 'utf8') : '';
}

async function as(role: string, user = '00000000-0000-0000-0000-000000000001'): Promise<void> {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
  if (role !== 'owner') await db.exec(`set role ${role}`);
}

async function legacy(day: string): Promise<unknown[]> {
  return (await db.query(`select * from public.vw_profit_hourly
    where hora >= $1::timestamptz and hora <= $2::timestamptz order by hora`,
  [`${day}T00:00:00`, `${day}T23:59:59`])).rows;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin; create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    grant usage on schema public,auth to anon,authenticated,service_role;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
    $$;
    create table public.profiles(id uuid primary key,role text,is_active boolean);
    insert into profiles values
      ('00000000-0000-0000-0000-000000000001','admin',true),
      ('00000000-0000-0000-0000-000000000002','superempleado',true),
      ('00000000-0000-0000-0000-000000000003','empleado',true),
      ('00000000-0000-0000-0000-000000000004','empleado',false);
    create function public.is_active_employee() returns boolean language plpgsql stable security definer as $$
    begin return exists(select 1 from public.profiles where id=auth.uid() and is_active=true); end; $$;
    create table public.clientes(rif text);
    create table public.productos(codigo_interno text primary key,costo numeric);
    create table public.ventas(id integer primary key,fecha_emision date,created_at timestamptz,status integer);
    create table public.ventas_detalle(id integer primary key,venta_id integer,codigo_producto text,cantidad numeric,precio_venta numeric);
    create index idx_ventas_created_at on public.ventas(created_at desc);
    create index idx_ventas_detalle_venta_id on public.ventas_detalle(venta_id);
    ${['ventas', 'ventas_detalle', 'productos'].map(table => `
      alter table public.${table} enable row level security;
      grant select on public.${table} to authenticated,service_role;
      create policy employee_read on public.${table} for select to authenticated using ((select is_active_employee()));
      create policy service_all on public.${table} for all to service_role using (true);
    `).join('')}
    insert into productos values ('A',2),('01404',0);
    insert into ventas values
      (1,'2026-03-08','2026-03-08T00:00:00Z',1),
      (2,'2026-03-08','2026-03-08T04:00:00Z',1),
      (3,'2026-03-08','2026-03-08T06:59:59Z',1),
      (4,'2026-03-08','2026-03-08T07:00:00Z',1),
      (5,'2026-03-08','2026-03-08T23:59:59.999999Z',1),
      (6,'2026-03-09','2026-03-09T00:00:00Z',1),
      (7,'2026-03-08','2026-03-08T12:00:00Z',0),
      (8,'2026-03-08','2026-03-08T12:00:00Z',1),
      (9,'2026-11-01','2026-11-01T05:30:00Z',1),
      (10,'2026-11-01','2026-11-01T06:30:00Z',1),
      (11,'2026-03-08','2026-03-08T13:00:00Z',1),
      (12,'2026-03-08','2026-03-08T14:00:00Z',1);
    insert into ventas_detalle select id,id,'A',2,5.123456 from ventas where id not in (8,11,12);
    insert into ventas_detalle values (8,8,'01404',1,999),(11,11,'A',1000001,5),(12,12,'A',-1,5);
    insert into ventas select n,'2020-01-01','2020-01-01T00:00:00Z',1 from generate_series(100,10099)n;
    analyze ventas; analyze ventas_detalle; analyze productos;
  `);
  await db.exec(readFileSync(join(root, 'migrations/024_perf_profit_views_direct.sql'), 'utf8'));
  await db.exec('grant select on vw_profit_hourly,vw_profit_daily to authenticated,service_role');
});

afterAll(async () => { await db.close(); });

it('preserves legacy rows, timezone boundaries and invoker access with an indexed raw range', async () => {
  const before = (await db.query("select pg_get_viewdef(oid) as definition,relacl,reloptions,relowner from pg_class where oid='public.vw_profit_hourly'::regclass")).rows;
  await db.exec(migration());
  expect((await db.query("select to_regprocedure('public.get_profit_hourly(date)')::text as signature")).rows).toEqual([{ signature: 'get_profit_hourly(date)' }]);
  for (const zone of ['UTC', 'America/Caracas', 'America/New_York']) {
    await as('owner');
    await db.query("select set_config('TimeZone',$1,false)", [zone]);
    for (const day of ['2026-03-08', '2026-03-09', '2026-11-01', '2026-12-01']) {
      await as('authenticated');
      expect((await db.query('select * from public.get_profit_hourly($1::date)', [day])).rows).toEqual(await legacy(day));
    }
  }
  await as('owner');
  await db.exec("set timezone='UTC'");
  await as('authenticated');
  const rows = (await db.query<{ num_ventas: number; ingreso_bruto: string }>('select * from get_profit_hourly($1::date)', ['2026-03-08'])).rows;
  expect(rows.reduce((sum, row) => sum + Number(row.num_ventas), 0)).toBe(7);
  expect(rows.reduce((sum, row) => sum + Number(row.ingreso_bruto), 0)).toBeCloseTo(56.2345, 4);
  const plan = JSON.stringify((await db.query("explain (format json) select * from get_profit_hourly('2026-03-08'::date)")).rows);
  expect(plan).toContain('idx_ventas_created_at');
  expect(plan).toContain('Index Cond');
  for (const user of [1, 2, 3, 4, 5]) {
    await as('authenticated', `00000000-0000-0000-0000-${String(user).padStart(12, '0')}`);
    const actual = (await db.query("select * from get_profit_hourly('2026-03-08')")).rows;
    expect(actual.length > 0).toBe(user < 4);
    expect(actual).toEqual(await legacy('2026-03-08'));
  }
  await as('authenticated', '');
  expect((await db.query("select * from get_profit_hourly('2026-03-08')")).rows).toEqual([]);
  await as('anon');
  await expect(db.query("select * from get_profit_hourly('2026-03-08')")).rejects.toThrow('permission denied');
  await as('service_role');
  expect((await db.query("select * from get_profit_hourly('2026-03-08')")).rows.length).toBeGreaterThan(0);
  await as('owner');
  expect((await db.query("select pg_get_viewdef(oid) as definition,relacl,reloptions,relowner from pg_class where oid='public.vw_profit_hourly'::regclass")).rows).toEqual(before);
  const functionMetadata = (await db.query("select prosecdef,provolatile,has_function_privilege('anon',oid,'execute') as anon,has_function_privilege('authenticated',oid,'execute') as authenticated from pg_proc where oid='public.get_profit_hourly(date)'::regprocedure")).rows;
  expect(functionMetadata).toEqual([{ prosecdef: false, provolatile: 's', anon: false, authenticated: true }]);
  await db.exec(readFileSync(join(root, 'rollbacks/profit_hourly_range.sql'), 'utf8'));
  expect((await db.query("select to_regprocedure('public.get_profit_hourly(date)') as signature")).rows).toEqual([{ signature: null }]);
  expect((await db.query("select pg_get_viewdef(oid) as definition,relacl,reloptions,relowner from pg_class where oid='public.vw_profit_hourly'::regclass")).rows).toEqual(before);
  await db.exec(migration());
  await expect(db.exec(migration())).rejects.toThrow('already exists');
  await db.exec('rollback');
  await db.exec(readFileSync(join(root, 'rollbacks/profit_hourly_range.sql'), 'utf8'));
  await db.exec("create function public.get_profit_hourly(date) returns integer language sql as $$select 7$$");
  await expect(db.exec(migration())).rejects.toThrow('already exists');
  await db.exec('rollback');
  await expect(db.exec(readFileSync(join(root, 'rollbacks/profit_hourly_range.sql'), 'utf8'))).rejects.toThrow('refusing rollback');
  await db.exec('rollback');
  expect((await db.query("select get_profit_hourly('2026-03-08') as prior")).rows).toEqual([{ prior: 7 }]);
});
