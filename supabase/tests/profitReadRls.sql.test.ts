import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

jest.setTimeout(120_000);
const tables = ['ventas', 'ventas_detalle', 'productos'];
const root = join(__dirname, '..');
let db: PGlite;

function migration(): string {
  const name = readdirSync(join(root, 'migrations')).find(file => file.endsWith('_profit_read_rls_initplan.sql'));
  return name ? readFileSync(join(root, 'migrations', name), 'utf8') : '';
}

async function as(role: string, user = ''): Promise<void> {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
  if (role !== 'owner') await db.exec(`set role ${role}`);
}

async function metadata(): Promise<unknown> {
  await as('owner');
  return (await db.query(`select tablename, policyname, permissive, roles, cmd, qual, with_check
    from pg_policies where schemaname='public' order by tablename,policyname`)).rows;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    grant usage on schema public,auth to anon,authenticated,service_role;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
    $$;
    create table public.profiles(id uuid primary key, role text, is_active boolean);
    insert into profiles values
      ('00000000-0000-0000-0000-000000000001','admin',true),
      ('00000000-0000-0000-0000-000000000002','superempleado',true),
      ('00000000-0000-0000-0000-000000000003','empleado',true),
      ('00000000-0000-0000-0000-000000000004','admin',false);
    -- Exact production helper captured through the authorized dashboard.
    create function public.is_active_employee() returns boolean language plpgsql stable security definer as $$
    begin
      return exists(select 1 from public.profiles where id=auth.uid() and is_active=true);
    end; $$;
    ${tables.map(table => `
      create table public.${table}(id integer primary key);
      insert into public.${table} select generate_series(1,100);
      alter table public.${table} enable row level security;
      grant select on public.${table} to authenticated,service_role;
      create policy "Active employees - read ${table}" on public.${table}
        for select to authenticated using (is_active_employee());
      create policy "Escritura service_role ${table}" on public.${table}
        for all to service_role using (true) with check (true);
    `).join('')}
  `);
});

afterAll(async () => { await db.close(); });

it('evaluates the employee guard as an InitPlan while retaining access and exact rollback', async () => {
  const before = await metadata();
  const helper = (await db.query("select pg_get_functiondef('public.is_active_employee()'::regprocedure) as body")).rows;
  const grants = (await db.query("select relname,relacl from pg_class where relname in ('ventas','ventas_detalle','productos') order by relname")).rows;
  await db.exec(migration());
  for (const table of tables) {
    await as('authenticated', '00000000-0000-0000-0000-000000000001');
    const plan = JSON.stringify((await db.query(`explain (format json) select * from public.${table}`)).rows);
    expect(plan).toContain('InitPlan');
    for (const [user, allowed] of [[1, true], [2, true], [3, true], [4, false], [5, false]] as const) {
      await as('authenticated', `00000000-0000-0000-0000-${String(user).padStart(12, '0')}`);
      expect((await db.query(`select count(*)::int as n from public.${table}`)).rows).toEqual([{ n: allowed ? 100 : 0 }]);
    }
    await as('authenticated');
    expect((await db.query(`select count(*)::int as n from public.${table}`)).rows).toEqual([{ n: 0 }]);
    await as('anon');
    await expect(db.query(`select * from public.${table}`)).rejects.toThrow('permission denied');
    await as('service_role');
    expect((await db.query(`select count(*)::int as n from public.${table}`)).rows).toEqual([{ n: 100 }]);
  }
  await as('owner');
  expect((await db.query("select pg_get_functiondef('public.is_active_employee()'::regprocedure) as body")).rows).toEqual(helper);
  expect((await db.query("select relname,relacl from pg_class where relname in ('ventas','ventas_detalle','productos') order by relname")).rows).toEqual(grants);
  const changed = await metadata() as Record<string, unknown>[];
  expect(changed.map(row => ({ ...row, qual: (row.policyname as string).startsWith('Active employees') ? 'is_active_employee()' : row.qual }))).toEqual(before);
  await db.exec(readFileSync(join(root, 'rollbacks/profit_read_rls_initplan.sql'), 'utf8'));
  expect(await metadata()).toEqual(before);
  await db.exec(migration());
  await as('authenticated', '00000000-0000-0000-0000-000000000003');
  expect(JSON.stringify((await db.query('explain (format json) select * from public.ventas')).rows)).toContain('InitPlan');
  await as('owner');
  await db.exec('alter policy "Active employees - read ventas" on public.ventas using (false)');
  const drifted = await metadata();
  await expect(db.exec(migration())).rejects.toThrow('Unexpected read policy');
  await db.exec('rollback');
  expect(await metadata()).toEqual(drifted);
  expect((await db.query('select count(*)::int as n from ventas')).rows).toEqual([{ n: 100 }]);
});
