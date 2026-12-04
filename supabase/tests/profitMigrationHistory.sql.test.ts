import { PGlite } from '@electric-sql/pglite';
import { createHash } from 'crypto';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

jest.setTimeout(120_000);
const root = join(__dirname, '..');
const versions = ['20261204013529', '20261204013531'];
let db: PGlite;

function repair(): string {
  const path = join(root, 'maintenance/register_profit_migrations.sql');
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

async function snapshot(): Promise<unknown> {
  return (await db.query(`select
    (select jsonb_agg(to_jsonb(h) order by version) from supabase_migrations.schema_migrations h) history,
    (select jsonb_agg(to_jsonb(v)) from ventas v) data,
    (select jsonb_agg(to_jsonb(p) order by policyname) from pg_policies p where schemaname='public') policies,
    (select jsonb_agg(jsonb_build_array(proname,prosrc,proacl::text,prosecdef,provolatile,obj_description(oid,'pg_proc')) order by proname)
      from pg_proc where pronamespace='public'::regnamespace) functions`)).rows;
}

beforeEach(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$select null::uuid$$;
    create table profiles(id uuid, is_active boolean);
    create function public.is_active_employee() returns boolean language plpgsql stable security definer as $function$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.profiles 
    WHERE id = auth.uid() 
    AND is_active = true
  );
END;
$function$;
    create table ventas(id int, created_at timestamptz, status int);
    create table ventas_detalle(venta_id int, codigo_producto text, cantidad numeric, precio_venta numeric);
    create table productos(codigo_interno text, costo numeric);
    insert into ventas values(1,'2026-12-04T12:00:00Z',1);
    ${['ventas', 'ventas_detalle', 'productos'].map(table => `
      alter table ${table} enable row level security;
      create policy "Active employees - read ${table}" on ${table} for select to authenticated using (is_active_employee());
      grant select on ${table} to authenticated,service_role;
    `).join('')}
    create schema supabase_migrations;
    create table supabase_migrations.schema_migrations(
      version text primary key, statements text[], name text, created_by text,
      idempotency_key text unique, rollback text[]);
    insert into supabase_migrations.schema_migrations values
      ('older',array['select 1'],'unrelated','human','keep',array['select 2']);
  `);
  for (const name of ['20261204013529_profit_read_rls_initplan', '20261204013531_profit_hourly_range']) {
    await db.exec(readFileSync(join(root, 'migrations', `${name}.sql`), 'utf8'));
  }
});

afterEach(async () => { await db.close(); });

it('registers only missing applied versions with full statements and is idempotent', async () => {
  const before = await snapshot();
  await db.exec(repair());
  const rows = (await db.query(`select version,name,cardinality(statements) n from supabase_migrations.schema_migrations
    where version=any($1) order by version`, [versions])).rows;
  expect(rows).toEqual([
    { version: versions[0], name: 'profit_read_rls_initplan', n: 8 },
    { version: versions[1], name: 'profit_hourly_range', n: 9 },
  ]);
  const payloads = (await db.query<{ statements: string[] }>(`select statements from supabase_migrations.schema_migrations
    where version=any($1) order by version`, [versions])).rows;
  // Independent frozen payload digests from the upstream CLI statement splitter.
  expect(payloads.map(row => createHash('sha256').update(JSON.stringify(row.statements)).digest('hex'))).toEqual([
    '6ef840d9f4c911c4ea13f3bfd0f51ab1c43b1fc1722bf3be9bb94e3f738a1cfb',
    'ee454d61f1d92e46d79b7244bc5308b5aec53531e7c778b46eb0dc4f7f02f779',
  ]);
  await db.exec("update supabase_migrations.schema_migrations set created_by='keep actor',idempotency_key='keep key',rollback=array['keep rollback'] where version='20261204013529'");
  const registered = await snapshot();
  await db.exec(repair());
  expect(await snapshot()).toEqual(registered);
  await db.query('delete from supabase_migrations.schema_migrations where version=any($1)', [versions]);
  expect(await snapshot()).toEqual(before);
});

it.each(['name', 'statements'])('rejects conflicting %s without partial registration or metadata changes', async field => {
  await db.exec(repair());
  await db.query('delete from supabase_migrations.schema_migrations where version=$1', [versions[0]]);
  await db.exec(`update supabase_migrations.schema_migrations set ${field}=${field === 'name' ? "'wrong'" : "array['wrong']"}
    where version='20261204013531'`);
  const before = await snapshot();
  await expect(db.exec(repair())).rejects.toThrow('Conflicting migration history');
  await db.exec('rollback');
  expect(await snapshot()).toEqual(before);
});

it.each(['policy', 'helper', 'rpc', 'acl'])('rejects deployed %s drift and preserves all state', async drift => {
  const sql: Record<string, string> = {
    policy: 'alter policy "Active employees - read ventas" on ventas using (true)',
    helper: 'create or replace function is_active_employee() returns boolean language sql stable as $$select true$$',
    rpc: "comment on function get_profit_hourly(date) is 'different'",
    acl: 'grant execute on function get_profit_hourly(date) to anon',
  };
  await db.exec(sql[drift]);
  const before = await snapshot();
  await expect(db.exec(repair())).rejects.toThrow('Applied profit state mismatch');
  await db.exec('rollback');
  expect(await snapshot()).toEqual(before);
});
