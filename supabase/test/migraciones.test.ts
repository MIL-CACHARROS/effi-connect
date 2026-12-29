import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SUPABASE = fileURLToPath(new URL('..', import.meta.url));
const MIGRACIONES = join(SUPABASE, 'migrations');

// Lo mínimo de Supabase que las migraciones dan por existente. PGlite no trae pg_cron ni pg_net: se simulan con stubs.
const STUBS = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create role authenticator nologin;

-- Sin permisos por defecto para la API, como un proyecto creado con "Grant API access to new tables automatically"
-- apagado: la primera migración (permisos_api_por_defecto) es la que debe darlos.
alter default privileges in schema public revoke all on tables from anon, authenticated, service_role;

create schema auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text,
  raw_user_meta_data jsonb,
  last_sign_in_at timestamptz
);
create table auth.mfa_factors (id uuid primary key default gen_random_uuid(), user_id uuid not null, status text not null);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb
$$;
create function auth.role() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon')
$$;
grant usage on schema auth to anon, authenticated, service_role;

create schema vault;
create table vault.secrets (
  id uuid primary key default gen_random_uuid(),
  name text unique,
  description text not null default '',
  secret text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create view vault.decrypted_secrets as select id, name, description, secret, secret as decrypted_secret, created_at, updated_at from vault.secrets;
create function vault.create_secret(new_secret text, new_name text default null, new_description text default '', new_key_id uuid default null)
returns uuid language plpgsql as $$
declare v uuid;
begin
  insert into vault.secrets (secret, name, description) values (new_secret, new_name, coalesce(new_description, '')) returning id into v;
  return v;
end $$;
create function vault.update_secret(secret_id uuid, new_secret text default null, new_name text default null, new_description text default null, new_key_id uuid default null)
returns void language plpgsql as $$
begin
  update vault.secrets set secret = coalesce(new_secret, secret), name = coalesce(new_name, name),
    description = coalesce(new_description, description), updated_at = now() where id = secret_id;
end $$;

create schema extensions;
create function extensions.gen_random_bytes(n integer) returns bytea language plpgsql as $$
declare s text := '';
begin
  while length(s) < n * 2 loop s := s || md5(random()::text || clock_timestamp()::text); end loop;
  return decode(substr(s, 1, n * 2), 'hex');
end $$;

create schema cron;
create table cron.job (
  jobid bigserial primary key, schedule text not null, command text not null, nodename text default 'localhost',
  nodeport int default 5432, database text default 'postgres', username text default 'postgres',
  active boolean not null default true, jobname text unique
);
create function cron.schedule(job_name text, schedule text, command text) returns bigint language plpgsql as $$
declare v bigint;
begin
  insert into cron.job (jobname, schedule, command) values (job_name, schedule, command)
  on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command returning jobid into v;
  return v;
end $$;
create function cron.schedule(schedule text, command text) returns bigint language sql as $$
  insert into cron.job (schedule, command) values (schedule, command) returning jobid
$$;
create function cron.unschedule(job_name text) returns boolean language plpgsql as $$
begin delete from cron.job where jobname = job_name; return found; end $$;
create function cron.alter_job(job_id bigint, schedule text default null, command text default null, database text default null,
  username text default null, active boolean default null) returns void language sql as $$
  update cron.job set schedule = coalesce(alter_job.schedule, cron.job.schedule), command = coalesce(alter_job.command, cron.job.command),
    active = coalesce(alter_job.active, cron.job.active) where jobid = job_id
$$;

create schema net;
create function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
  headers jsonb default '{"Content-Type": "application/json"}'::jsonb, timeout_milliseconds integer default 5000)
returns bigint language sql as $$ select 1::bigint $$;
create function net.http_get(url text, params jsonb default '{}'::jsonb,
  headers jsonb default '{}'::jsonb, timeout_milliseconds integer default 5000)
returns bigint language sql as $$ select 1::bigint $$;
`;

const archivos = readdirSync(MIGRACIONES).filter((f) => f.endsWith('.sql')).sort();

function leer(f: string): string {
  let sql = readFileSync(join(MIGRACIONES, f), 'utf8');
  // PGlite no trae pg_cron ni pg_net: sus schemas ya existen como stubs, así que se quitan los "create extension" en memoria
  // (los archivos no se tocan).
  sql = sql.replace(/create\s+extension\s+(if\s+not\s+exists\s+)?"?(pg_cron|pg_net)"?[^;]*;/gi, '');
  return sql;
}

let db: PGlite;

async function como<T>(userId: string | null, fn: () => Promise<T>): Promise<T> {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId ?? '']);
  await db.exec('set role authenticated');
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
  }
}

describe('migraciones de Supabase', () => {
  beforeAll(async () => {
    db = new PGlite();
    await db.exec(STUBS);
    for (const f of archivos) {
      try {
        await db.exec(leer(f));
      } catch (e) {
        throw new Error(`Falló la migración ${f}: ${(e as Error).message}`);
      }
    }
  }, 180_000);

  afterAll(async () => {
    await db?.close();
  });

  it('hay migraciones y se aplican todas en orden sobre una base vacía', async () => {
    expect(archivos.length).toBeGreaterThan(70);
    const r = await db.query<{ n: number }>("select count(*)::int as n from pg_tables where schemaname = 'public'");
    expect(r.rows[0].n).toBeGreaterThan(20);
  });

  it('no deja tablas, vistas ni funciones con "dropi" en el nombre', async () => {
    const r = await db.query<{ nombre: string }>(`
      select c.relname as nombre from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname ilike '%dropi%'
      union all
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname ilike '%dropi%'`);
    expect(r.rows).toEqual([]);
  });

  it('ninguna función pública menciona Dropi en su cuerpo', async () => {
    const r = await db.query<{ proname: string }>(`
      select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosrc ilike '%dropi%'`);
    expect(r.rows).toEqual([]);
  });

  it('todas las tablas de public tienen RLS habilitado', async () => {
    const r = await db.query<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public' and not rowsecurity order by 1",
    );
    expect(r.rows).toEqual([]);
  });

  // La lista de nombres a vigilar (clientes, IDs de Effi, proyectos) NO va en el repo público: se lee de
  // supabase/test/.prohibidos.txt (ignorado por git), una palabra o regex por línea. Sin ese archivo solo se vigila Dropi.
  it('ni migraciones, funciones ni generador mencionan clientes reales ni proyectos concretos', () => {
    const archivoLocal = join(SUPABASE, 'test', '.prohibidos.txt');
    const locales = existsSync(archivoLocal)
      ? readFileSync(archivoLocal, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
      : [];
    const prohibido = new RegExp(['dropi', ...locales].join('|'), 'i');
    const archivosTexto: string[] = [];
    const recorrer = (dir: string) => {
      for (const e of readdirSync(dir)) {
        if (e === 'node_modules' || e === 'test') continue;
        const p = join(dir, e);
        if (statSync(p).isDirectory()) recorrer(p);
        else archivosTexto.push(p);
      }
    };
    recorrer(SUPABASE);
    const hallazgos: string[] = [];
    for (const p of archivosTexto) {
      const t = readFileSync(p, 'utf8');
      const nombre = p.slice(SUPABASE.length);
      if (prohibido.test(nombre)) hallazgos.push(`nombre: ${nombre}`);
      t.split('\n').forEach((l, i) => {
        if (prohibido.test(l)) hallazgos.push(`${nombre}:${i + 1}: ${l.trim().slice(0, 100)}`);
      });
    }
    expect(hallazgos).toEqual([]);
  });

  it('el SQL no deja cuentas ni sociedades de ejemplo sembradas', async () => {
    const r = await db.query<{ n: number }>('select count(*)::int as n from public.effi_accounts');
    expect(r.rows[0].n).toBe(0);
  });

  describe('permisos por cuenta (SECURITY DEFINER)', () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const sinAcceso = '00000000-0000-0000-0000-000000000002';
    const conAcceso = '00000000-0000-0000-0000-000000000003';

    beforeAll(async () => {
      // El primer usuario queda como dueño por el trigger app_nuevo_usuario.
      await db.query("insert into auth.users (id, email) values ($1, 'dueno@example.com'), ($2, 'sin@example.com'), ($3, 'con@example.com')", [
        dueno,
        sinAcceso,
        conAcceso,
      ]);
      await db.exec(`
        insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values
          ('T_UNO', 'Tienda de prueba', 'tienda', 'GT', 'GTQ', 1),
          ('P_UNO', 'Proveeduría de prueba', 'proveeduria', 'GT', 'GTQ', 2);
        update public.app_usuarios set rol = 'empleado', activo = true where user_id = '${conAcceso}';
        insert into public.app_permisos (user_id, cuenta, modulos) values
          ('${conAcceso}', 'T_UNO', array['automatizacion']),
          ('${conAcceso}', 'P_UNO', array['resumen']);
      `);
    });

    it('una tienda nueva entra a la vigilancia del agente (auto_config) y la creación sigue apagada', async () => {
      const r = await db.query<{ modo: string; creacion_habilitada: boolean }>(
        "select modo, creacion_habilitada from public.auto_config where cuenta = 'T_UNO'",
      );
      expect(r.rows).toEqual([{ modo: 'vigilar', creacion_habilitada: false }]);
      const h = await db.query<{ ok: boolean }>("select public.auto_creacion_habilitada('T_UNO') as ok");
      expect(h.rows[0].ok).toBe(false);
    });

    it('auto_lista: sin acceso a la cuenta no devuelve la config', async () => {
      const q = () => db.query<{ modo: string | null; n: number }>(
        "select public.auto_lista('T_UNO', 3) -> 'config' ->> 'modo' as modo, jsonb_array_length(public.auto_lista('T_UNO', 3) -> 'ordenes') as n",
      );
      const sin = await como(sinAcceso, q);
      expect(sin.rows[0].modo).toBeNull();
      const anon = await como(null, q);
      expect(anon.rows[0].modo).toBeNull();
      const con = await como(conAcceso, q);
      expect(con.rows[0].modo).toBe('vigilar');
      const owner = await como(dueno, q);
      expect(owner.rows[0].modo).toBe('vigilar');
    });

    it('auto_lista: el acceso a otra cuenta no abre la config de esta', async () => {
      // conAcceso solo tiene el módulo "resumen" en P_UNO: no debe ver nada de automatización allí.
      const r = await como(conAcceso, () => db.query<{ modo: string | null }>(
        "select public.auto_lista('P_UNO', 3) -> 'config' ->> 'modo' as modo",
      ));
      expect(r.rows[0].modo).toBeNull();
    });

    it('prov_datos: sin acceso no devuelve el avance de carga de la proveeduría', async () => {
      const q = () => db.query<{ carga: string }>("select (public.prov_datos('P_UNO', '2026-01-01', '2026-01-31') -> 'carga')::text as carga");
      const sin = await como(sinAcceso, q);
      expect(sin.rows[0].carga).toBe('null');
      const owner = await como(dueno, q);
      expect(owner.rows[0].carga).toContain('avance');
    });

    it('la creación de remisiones exige creación habilitada en la cuenta (no un slug fijo)', async () => {
      await expect(
        como(dueno, () => db.query("select public.auto_cambiar_modo('T_UNO', 'automatico')")),
      ).rejects.toThrow(/no está habilitado/);
      await db.exec("update public.auto_config set creacion_habilitada = true where cuenta = 'T_UNO'");
      await como(dueno, () => db.query("select public.auto_cambiar_modo('T_UNO', 'automatico')"));
      const r = await db.query<{ modo: string }>("select modo from public.auto_config where cuenta = 'T_UNO'");
      expect(r.rows[0].modo).toBe('automatico');
    });
  });

  describe('permisos por módulo', () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const soloNovedades = '00000000-0000-0000-0000-000000000011';
    const conResumen = '00000000-0000-0000-0000-000000000012';
    const socio = '00000000-0000-0000-0000-000000000013';
    // "Hoy" en la zona de la tienda (tz_offset_min por defecto: −300), no en UTC: después de las 7 p. m. en Colombia
    // la fecha UTC ya es mañana y el filtro por día no encontraría la guía.
    const hoy = new Date(Date.now() - 300 * 60_000).toISOString().slice(0, 10);
    const mes = hoy.slice(0, 8) + '01';

    beforeAll(async () => {
      await db.query(
        "insert into auth.users (id, email) values ($1, 'nov@example.com'), ($2, 'res@example.com'), ($3, 'socio@example.com')",
        [soloNovedades, conResumen, socio],
      );
      await db.exec(`
        insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('T_MOD', 'Tienda módulos', 'tienda', 'GT', 'GTQ', 3);
        update public.app_usuarios set rol = 'empleado', activo = true where user_id in ('${soloNovedades}', '${conResumen}');
        update public.app_usuarios set rol = 'socio', sociedades = array['Mil Cacharros'] where user_id = '${socio}';
        insert into public.app_permisos (user_id, cuenta, modulos) values
          ('${soloNovedades}', 'T_MOD', array['novedades']),
          ('${conResumen}', 'T_MOD', array['resumen']);
        insert into public.effi_guias (cuenta, empresa, sucursal, id, guia, fecha_trans, est_guia_efficommerce, valor_declarado)
          values ('T_MOD', 3, 1, 1, 'G1', now(), 2, 100);
        insert into public.app_publicidad_diaria (cuenta, fecha, cuenta_ads, monto_cop) values ('T_MOD', '${hoy}', 'ads1', 5000);
        insert into public.app_gastos_mensuales (cuenta, mes, tipo, concepto, monto) values ('T_MOD', '${mes}', 'apps', 'herramienta', 700);
      `);
    });

    const despachados = (u: string) =>
      como(u, async () => {
        const r = await db.query<{ n: number }>(`select (public.kpi_despacho('T_MOD', '${hoy}', '${hoy}') -> 'despachado' ->> 'n')::int as n`);
        return r.rows[0].n;
      });
    const utilidad = (u: string) =>
      como(u, async () => {
        const r = await db.query<{ pub: string | null; apps: string }>(
          `select public.kpi_utilidad('T_MOD', '${hoy}', '${hoy}') -> 'publicidad' ->> 'cop' as pub,
                  public.kpi_utilidad('T_MOD', '${hoy}', '${hoy}') -> 'gastos' -> 'apps' ->> 'total' as apps`,
        );
        return r.rows[0];
      });
    const filasPublicidad = (u: string) =>
      como(u, async () => {
        const r = await db.query<{ a: number; b: number }>(
          "select (select count(*) from public.app_publicidad_diaria)::int as a, (select count(*) from public.app_gastos_mensuales)::int as b",
        );
        return r.rows[0];
      });

    it('empleado con solo "novedades": no obtiene kpi_despacho, kpi_utilidad ni publicidad de la cuenta', async () => {
      expect(await despachados(soloNovedades)).toBe(0);
      const u = await utilidad(soloNovedades);
      expect(Number(u.pub ?? 0)).toBe(0);
      expect(Number(u.apps)).toBe(0);
      expect(await filasPublicidad(soloNovedades)).toEqual({ a: 0, b: 0 });
    });

    it('empleado con "resumen" sí ve esos datos', async () => {
      expect(await despachados(conResumen)).toBe(1);
      const u = await utilidad(conResumen);
      expect(Number(u.pub)).toBe(5000);
      expect(Number(u.apps)).toBe(700);
      // Las tablas de publicidad son solo de dueño y socios, aunque el empleado tenga "resumen"; los gastos sí los ve.
      expect(await filasPublicidad(conResumen)).toEqual({ a: 0, b: 1 });
    });

    it('dueño y socio siguen viendo todo', async () => {
      for (const u of [dueno, socio]) {
        expect(await despachados(u)).toBe(1);
        expect(Number((await utilidad(u)).pub)).toBe(5000);
        expect(await filasPublicidad(u)).toEqual({ a: 1, b: 1 });
      }
    });

    it('app_cuentas_visibles_en es la unión de los módulos y no la puede ejecutar anon', async () => {
      const r = await como(conResumen, () => db.query<{ v: string[] }>("select public.app_cuentas_visibles_en(array['resumen', 'novedades']) as v"));
      expect(r.rows[0].v).toEqual(['T_MOD']);
      const n = await como(soloNovedades, () => db.query<{ v: string[] }>("select public.app_cuentas_visibles_en(array['resumen', 'dinero']) as v"));
      expect(n.rows[0].v).toEqual([]);
      const g = await db.query<{ ok: boolean }>("select has_function_privilege('anon', 'public.app_cuentas_visibles_en(text[])', 'execute') as ok");
      expect(g.rows[0].ok).toBe(false);
    });

    it('En vivo: con solo "guias" la operación sale pero los campos de dinero salen en 0/false; con "dinero" o "resumen" salen llenos', async () => {
      const soloGuias = '00000000-0000-0000-0000-000000000014';
      const conDinero = '00000000-0000-0000-0000-000000000015';
      await db.query("insert into auth.users (id, email) values ($1, 'guias@example.com'), ($2, 'dinero@example.com')", [soloGuias, conDinero]);
      await db.exec(`
        update public.app_usuarios set rol = 'empleado', activo = true where user_id in ('${soloGuias}', '${conDinero}');
        insert into public.app_permisos (user_id, cuenta, modulos) values
          ('${soloGuias}', 'T_MOD', array['guias']), ('${conDinero}', 'T_MOD', array['guias', 'dinero']);
        insert into public.effi_wallet (cuenta, id, t_movimiento, valor, vigente, fecha_trans) values ('T_MOD', 1, 1, 300, true, now());
        insert into public.effi_guia_estados (cuenta, empresa, sucursal, id_guia, fecha_hist_est, guia_inicial_adicional, est_guia_new, est_guia_new_efficommerce)
          values ('T_MOD', 3, 1, 1, now(), false, 2, 2);
        update public.effi_guias set valor_recaudo = 100, fecha_recaudo = now() where cuenta = 'T_MOD' and id = 1;
      `);
      const leer = (u: string) =>
        como(u, async () => {
          const r = await db.query<{ recaudo: string; pagos: string; eventos: number; valor: string; pagada: boolean; ops: number }>(
            `with v as (select public.envivo_vivo(array['T_MOD'], 60) as j)
             select (j -> 'pulso' -> 'cuentas' -> 0 ->> 'recaudo_hoy') as recaudo, (j -> 'pulso' -> 'cuentas' -> 0 ->> 'pagos_hoy') as pagos,
                    jsonb_array_length(j -> 'eventos') as eventos, (j -> 'eventos' -> 0 ->> 'valor_recaudo') as valor,
                    (j -> 'eventos' -> 0 ->> 'pagada')::boolean as pagada,
                    (select count(*) from jsonb_each(j -> 'pulso' -> 'cuentas' -> 0 -> 'hoy'))::int as ops
             from v`,
          );
          return r.rows[0];
        });
      const sin = await leer(soloGuias);
      expect(sin.eventos).toBe(1);
      expect(Number(sin.recaudo)).toBe(0);
      expect(Number(sin.pagos)).toBe(0);
      expect(Number(sin.valor)).toBe(0);
      expect(sin.pagada).toBe(false);
      for (const u of [conDinero, conResumen, dueno, socio]) {
        const con = await leer(u);
        if (u === conResumen) {
          // "resumen" no incluye "guias": no ve En vivo, pero si lo viera el dinero saldría lleno (ver app_cuentas_visibles_en).
          expect(con.eventos).toBe(0);
          continue;
        }
        expect(Number(con.recaudo)).toBe(300);
        expect(Number(con.pagos)).toBe(1);
        expect(Number(con.valor)).toBe(100);
        expect(con.pagada).toBe(true);
      }
    });

    it('ninguna función ni política pública usa app_cuentas_visibles() sin módulo', async () => {
      const f = await db.query<{ proname: string }>(
        "select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prosrc ~ 'app_cuentas_visibles[(][)]'",
      );
      expect(f.rows).toEqual([]);
      const p = await db.query<{ policyname: string }>(
        "select policyname from pg_policies where schemaname = 'public' and (coalesce(qual, '') || coalesce(with_check, '')) ~ 'app_cuentas_visibles[(][)]'",
      );
      expect(p.rows).toEqual([]);
    });
  });

  describe('effi_ingest (lo que guarda el sync de Effi)', () => {
    const resp = (data: unknown[]) => JSON.stringify({ ok: true, data, paginacion: { total: data.length, total_paginas: 1 } });
    const ingest = async (recurso: string, data: unknown[]) =>
      (await db.query<{ n: number }>('select public.effi_ingest($1, $2, $3::jsonb) as n', ['TIENDA_ING', recurso, resp(data)])).rows[0]!.n;

    beforeAll(async () => {
      await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, tz_offset_min) values ('TIENDA_ING', 'Ingesta', 'tienda', 'CO', 'COP', -300)`);
    });

    it('guarda guías, quita campos vacíos y toma la empresa de la primera guía', async () => {
      const g = { id: 1, empresa: 555, sucursal: 1, guia: '9001', recaudo: 1, valor_recaudo: '89900.00', fecha_trans: '2026-10-20 15:00:00', fecha_estado_final: '' };
      expect(await ingest('guias', [g])).toBe(1);
      expect(await ingest('guias', [g])).toBe(1); // upsert: actualiza, no duplica
      const r = await db.query<{ n: number; empresa: string; utc: string }>(
        `select (select count(*)::int from public.effi_guias where cuenta = 'TIENDA_ING') n,
                (select empresa_id::text from public.effi_accounts where slug = 'TIENDA_ING') empresa,
                (select to_char(fecha_trans at time zone 'UTC', 'YYYY-MM-DD HH24:MI') from public.effi_guias where cuenta = 'TIENDA_ING') utc`);
      expect(r.rows[0]).toEqual({ n: 1, empresa: '555', utc: '2026-10-20 15:00' });
    });

    it('guarda el historial (id → id_guia, empresa de la cuenta), no lo duplica y actualiza el último cambio', async () => {
      const h = { id: 1, sucursal: 1, fecha_hist_est: '2026-10-22 08:30:00', guia_inicial_adicional: 1, est_guia_new: 4, estado_new: 'Entregada', guia: '9001' };
      expect(await ingest('hist', [h])).toBe(1);
      expect(await ingest('hist', [h])).toBe(0);
      const r = await db.query<{ u: string }>(`select to_char(ultimo_cambio_estado at time zone 'UTC', 'YYYY-MM-DD HH24:MI') u from public.effi_guias where cuenta = 'TIENDA_ING'`);
      expect(r.rows[0]!.u).toBe('2026-10-22 08:30');
    });

    it('guarda wallet y novedades, y rechaza recursos o cuentas desconocidas', async () => {
      expect(await ingest('wallet', [{ id: 77, t_movimiento: 1, tipo_movimiento: 'Recaudo de venta', valor: '89900.00', guia_inicial: '9001', fecha_trans: '2026-10-23 10:00:00' }])).toBe(1);
      expect(await ingest('novedades_2', [{ id: 5, empresa: 555, guia: '9001', estado_novedad: 'Abierta' }])).toBe(1);
      await expect(ingest('otra_cosa', [{ id: 1 }])).rejects.toThrow(/Recurso desconocido/);
      await expect(db.query(`select public.effi_ingest('NO_EXISTE', 'guias', '{"data":[]}')`)).rejects.toThrow(/Cuenta desconocida/);
    });

    it('un usuario con sesión no puede llamarla', async () => {
      await expect(como(null, () => db.query(`select public.effi_ingest('TIENDA_ING', 'guias', '{"data":[]}')`))).rejects.toThrow(/permission denied/);
    });

    it('deja programados el sync cada minuto y el refresco de resúmenes activo', async () => {
      const r = await db.query<{ jobname: string; active: boolean }>(`select jobname, active from cron.job where jobname in ('effi-sync', 'effi-resumenes') order by 1`);
      expect(r.rows).toEqual([{ jobname: 'effi-resumenes', active: true }, { jobname: 'effi-sync', active: true }]);
      const ag = await db.query<{ jobname: string }>(`select jobname from cron.job where jobname in ('auto-vigilancia', 'auto-convertir') order by 1`);
      expect(ag.rows.map((x) => x.jobname)).toEqual(['auto-convertir', 'auto-vigilancia']);
    });
  });

  describe('script conectar-cuenta-effi.sql', () => {
    const script = readFileSync(join(SUPABASE, 'scripts', 'conectar-cuenta-effi.sql'), 'utf8');

    it('sin API key no hace nada y avisa', async () => {
      await expect(db.exec(script)).rejects.toThrow(/Pega tu API key/);
    });

    it('con la key crea la cuenta, guarda la key en Vault, encola la historia y apaga la demo', async () => {
      await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa) values ('DEMO_X_CO', 'demo', 'tienda', 'CO', 'COP')`);
      const sql = script
        .replace("'PEGA_AQUI_TU_API_KEY';", "'clave-de-prueba-0123456789-abcdef';")
        .replace("'TIENDA_CO';", "'TIENDA_SCRIPT_GT';")
        .replace("v_pais         text    := 'CO';", "v_pais         text    := 'GT';");
      await db.exec(sql);
      const r = await db.query<Record<string, unknown>>(`
        select (select divisa from public.effi_accounts where slug = 'TIENDA_SCRIPT_GT') divisa,
               (select tz_offset_min from public.effi_accounts where slug = 'TIENDA_SCRIPT_GT') tz,
               (select count(*)::int from vault.decrypted_secrets where name = 'effi_api_key_TIENDA_SCRIPT_GT' and decrypted_secret = 'clave-de-prueba-0123456789-abcdef') key,
               (select string_agg(recurso, ',' order by id) from public.effi_sync_jobs where cuenta = 'TIENDA_SCRIPT_GT') jobs,
               (select activa from public.effi_accounts where slug = 'DEMO_X_CO') demo_activa`);
      expect(r.rows[0]).toEqual({ divisa: 'GTQ', tz: -360, key: 1, jobs: 'guias,hist,wallet,novedades_1,novedades_2', demo_activa: false });
      // Correrlo otra vez (p. ej. al renovar la key) no duplica la carga histórica.
      await db.exec(sql);
      const j = await db.query<{ n: number }>(`select count(*)::int n from public.effi_sync_jobs where cuenta = 'TIENDA_SCRIPT_GT'`);
      expect(j.rows[0]!.n).toBe(5);
    });
  });

  describe('effi_renombrar_cuenta', () => {
    it('mueve guías, historial, sync y la API key al nombre nuevo y borra el viejo', async () => {
      await db.exec(`
        insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('REN_EFFI', 'Ren', 'tienda', 'CO', 'COP', 7);
        insert into public.effi_guias (cuenta, empresa, sucursal, id, guia) values ('REN_EFFI', 7, 1, 1, 'R1');
        insert into public.effi_guia_estados (cuenta, empresa, sucursal, id_guia, fecha_hist_est, guia_inicial_adicional, est_guia_new) values ('REN_EFFI', 7, 1, 1, now(), true, 2);
        insert into public.effi_sync_jobs (cuenta, recurso, desde_utc, hasta_utc, avance_utc) values ('REN_EFFI', 'guias', now() - interval '1 day', now(), now() - interval '1 day');
        select public.effi_set_api_key('REN_EFFI', 'clave-de-prueba-renombrar-123456');
      `);
      await db.exec(`select public.effi_renombrar_cuenta('REN_EFFI', 'REN_CO')`);
      const r = await db.query<Record<string, unknown>>(`
        select (select count(*)::int from public.effi_accounts where slug = 'REN_EFFI') viejo,
               (select empresa_id::int from public.effi_accounts where slug = 'REN_CO') empresa,
               (select count(*)::int from public.effi_guias where cuenta = 'REN_CO') guias,
               (select count(*)::int from public.effi_guia_estados where cuenta = 'REN_CO') estados,
               (select count(*)::int from public.effi_sync_jobs where cuenta = 'REN_CO') jobs,
               (select count(*)::int from vault.decrypted_secrets where name = 'effi_api_key_REN_CO' and decrypted_secret = 'clave-de-prueba-renombrar-123456') key,
               (select bloqueado_hasta = '-infinity' from public.effi_sync_lock) candado_libre`);
      expect(r.rows[0]).toEqual({ viejo: 0, empresa: 7, guias: 1, estados: 1, jobs: 1, key: 1, candado_libre: true });
    });

    it('rechaza nombres inválidos o ya usados', async () => {
      await expect(db.exec(`select public.effi_renombrar_cuenta('REN_CO', 'minusculas')`)).rejects.toThrow(/MAYÚSCULAS/);
      await expect(db.exec(`select public.effi_renombrar_cuenta('NO_EXISTE_CO', 'OTRA_CO')`)).rejects.toThrow(/desconocida/);
    });

    it('el script de conexión exige que el nombre termine en el país', async () => {
      const script = readFileSync(join(SUPABASE, 'scripts', 'conectar-cuenta-effi.sql'), 'utf8')
        .replace("'PEGA_AQUI_TU_API_KEY';", "'clave-de-prueba-0123456789-abcdef';")
        .replace("'TIENDA_CO';", "'MI_MARCA_EFFI';");
      await expect(db.exec(script)).rejects.toThrow(/debe terminar en _CO/);
    });

    it('un usuario con sesión no puede renombrar cuentas', async () => {
      await expect(como(null, () => db.query(`select public.effi_renombrar_cuenta('REN_CO', 'REN2_CO')`))).rejects.toThrow(/permission denied/);
    });
  });

  describe('tiempo real (envivo_senales)', () => {
    it('una ingesta de varias filas deja una sola señal por cuenta', async () => {
      await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('RT_CO', 'RT', 'tienda', 'CO', 'COP', 9)`);
      await db.exec(`insert into public.effi_guia_estados (cuenta, empresa, sucursal, id_guia, fecha_hist_est, guia_inicial_adicional, est_guia_new)
        values ('RT_CO', 9, 1, 1, now(), true, 2), ('RT_CO', 9, 1, 2, now(), true, 4)`);
      const r = await db.query<{ n: number }>(`select count(*)::int n from public.envivo_senales where cuenta = 'RT_CO'`);
      expect(r.rows[0]!.n).toBe(1);
    });

    it('las órdenes del agente también marcan la cuenta', async () => {
      await db.exec(`delete from public.envivo_senales where cuenta = 'RT_CO'`);
      await db.exec(`insert into public.auto_ordenes (cuenta, sucursal, id, fecha_orden) values ('RT_CO', 1, 77, now())`);
      const r = await db.query<{ n: number }>(`select count(*)::int n from public.envivo_senales where cuenta = 'RT_CO'`);
      expect(r.rows[0]!.n).toBe(1);
    });

    it('un usuario sin acceso a la cuenta no ve su señal', async () => {
      const r = await como('00000000-0000-0000-0000-0000000000ee', () => db.query(`select * from public.envivo_senales where cuenta = 'RT_CO'`));
      expect(r.rows).toEqual([]);
    });

    it('las funciones del webhook solo las usa el servidor', async () => {
      for (const f of [`effi_sync_token_valor()`, `effi_webhook_secreto('RT_CO', 'guia_transporte.tracking')`,
        `effi_set_webhook_secreto('RT_CO', 'guia_transporte.tracking', 'x')`]) {
        await expect(como(null, () => db.query(`select public.${f}`))).rejects.toThrow(/permission denied/);
      }
    });

    it('guarda y lee el secreto de un webhook', async () => {
      await db.exec(`select public.effi_set_webhook_secreto('RT_CO', 'guia_transporte.tracking', 'secreto-de-prueba-64')`);
      const r = await db.query<{ s: string }>(`select public.effi_webhook_secreto('RT_CO', 'guia_transporte.tracking') s`);
      expect(r.rows[0]!.s).toBe('secreto-de-prueba-64');
      await expect(db.exec(`select public.effi_set_webhook_secreto('RT_CO', 'evento raro', 'x')`)).rejects.toThrow(/Evento inválido/);
    });

    it('con un secreto guardado, la cuenta exige firma en todos sus avisos', async () => {
      const r = await db.query<{ rt: boolean; otra: boolean }>(
        `select public.effi_webhook_requiere_firma('RT_CO') rt, public.effi_webhook_requiere_firma('RT_OTRA_CO') otra`);
      expect(r.rows[0]).toEqual({ rt: true, otra: false });
      await expect(como(null, () => db.query(`select public.effi_webhook_requiere_firma('RT_CO')`))).rejects.toThrow(/permission denied/);
    });

    it('el freno del webhook deja pasar un disparo por clave cada N segundos', async () => {
      const reservar = async (c: string) => (await db.query<{ ok: boolean }>(`select public.effi_webhook_reservar($1, 5) ok`, [c])).rows[0]!.ok;
      expect(await reservar('sync')).toBe(true);
      expect(await reservar('sync')).toBe(false);
      expect(await reservar('vigilar:RT_CO')).toBe(true);
      await db.exec(`update public.effi_webhook_cooldown set ultimo = now() - interval '6 seconds' where clave = 'sync'`);
      expect(await reservar('sync')).toBe(true);
      await expect(como(null, () => db.query(`select public.effi_webhook_reservar('sync', 5)`))).rejects.toThrow(/permission denied/);
    });

    it('la vigilancia de órdenes corre cada minuto', async () => {
      const r = await db.query<{ schedule: string }>(`select schedule from cron.job where jobname = 'auto-vigilancia'`);
      expect(r.rows[0]!.schedule).toBe('* * * * *');
    });
  });

  describe('configuración desde el panel (app_config_*)', () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    const KEY = 'clave-panel-0123456789-abcdefghij';
    const SECRETO = 'a'.repeat(64);
    const guardar = (slug: string, key: string | null, nombre = 'Cuenta del panel') =>
      db.query(`select public.app_config_guardar_cuenta($1, $2, 'tienda', $3, $4)`, [slug, nombre, slug.slice(-2), key]);
    const lista = async () =>
      (await db.query<{ d: { funciones_listas: boolean; cuentas: Record<string, unknown>[] } | null }>(`select public.app_config_lista() d`)).rows[0]!.d;

    it('quien no es el dueño no ve ni cambia nada', async () => {
      for (const quien of [otro, null]) {
        expect(await como(quien, lista)).toBeNull();
        await expect(como(quien, () => guardar('CFG_GT', KEY))).rejects.toThrow(/Solo el dueño/);
        await expect(como(quien, () => db.query(`select public.app_config_guardar_secreto('T_UNO', 'guia_transporte.crear', $1)`, [SECRETO]))).rejects.toThrow(/Solo el dueño/);
        await expect(como(quien, () => db.query(`select public.app_config_borrar_secretos('T_UNO')`))).rejects.toThrow(/Solo el dueño/);
        await expect(como(quien, () => db.query(`select public.app_config_activar_cuenta('T_UNO', false)`))).rejects.toThrow(/Solo el dueño/);
        await expect(como(quien, () => db.query(`select public.app_config_guardar_funciones_url('https://ejemplo.supabase.co')`))).rejects.toThrow(/Solo el dueño/);
      }
    });

    it('anon no puede ejecutar ninguna', async () => {
      const r = await db.query<{ n: number }>(`
        select count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
        where s.nspname = 'public' and p.proname like 'app\_config\_%' and has_function_privilege('anon', p.oid, 'execute')`);
      expect(r.rows[0]!.n).toBe(0);
    });

    it('el dueño conecta una cuenta: key en Vault, historia encolada y la lista no trae la key', async () => {
      await como(dueno, () => guardar('CFG_GT', KEY));
      const r = await db.query<Record<string, unknown>>(`
        select (select divisa from public.effi_accounts where slug = 'CFG_GT') divisa,
               (select tz_offset_min from public.effi_accounts where slug = 'CFG_GT') tz,
               (select count(*)::int from vault.decrypted_secrets where name = 'effi_api_key_CFG_GT' and decrypted_secret = '${KEY}') key,
               (select string_agg(recurso, ',' order by id) from public.effi_sync_jobs where cuenta = 'CFG_GT') jobs`);
      expect(r.rows[0]).toEqual({ divisa: 'GTQ', tz: -360, key: 1, jobs: 'guias,hist,wallet,novedades_1,novedades_2' });
      const d = await como(dueno, lista);
      const c = d!.cuentas.find((x) => x.slug === 'CFG_GT')!;
      expect(c.tiene_key).toBe(true);
      expect(JSON.stringify(d)).not.toContain(KEY);
    });

    it('editar sin key conserva la guardada y no repite la carga histórica', async () => {
      await como(dueno, () => guardar('CFG_GT', '', 'Nombre nuevo'));
      const r = await db.query<Record<string, unknown>>(`
        select (select nombre from public.effi_accounts where slug = 'CFG_GT') nombre,
               (select count(*)::int from vault.decrypted_secrets where name = 'effi_api_key_CFG_GT' and decrypted_secret = '${KEY}') key,
               (select count(*)::int from public.effi_sync_jobs where cuenta = 'CFG_GT') jobs`);
      expect(r.rows[0]).toEqual({ nombre: 'Nombre nuevo', key: 1, jobs: 5 });
    });

    it('valida nombre corto, país y key', async () => {
      await expect(como(dueno, () => guardar('cfg_gt', KEY))).rejects.toThrow(/MAYÚSCULAS/);
      await expect(como(dueno, () => db.query(`select public.app_config_guardar_cuenta('CFG_CO', 'x', 'tienda', 'GT', $1)`, [KEY]))).rejects.toThrow(/terminar en _GT/);
      await expect(como(dueno, () => guardar('NUEVA_CO', null))).rejects.toThrow(/Pega la API key/);
      await expect(como(dueno, () => guardar('NUEVA_CO', 'corta'))).rejects.toThrow(/incompleta/);
      await expect(como(dueno, () => guardar('DEMO_X_CO', KEY))).rejects.toThrow(/DEMO_/);
    });

    it('guarda secretos por evento y al borrarlos no toca los de otra cuenta con nombre parecido', async () => {
      await como(dueno, () => guardar('CFG_GT_CO', KEY));
      await como(dueno, () => db.query(`select public.app_config_guardar_secreto('CFG_GT', 'guia_transporte.tracking', $1)`, [SECRETO]));
      await como(dueno, () => db.query(`select public.app_config_guardar_secreto('CFG_GT_CO', 'guia_transporte.crear', $1)`, [SECRETO]));
      await expect(como(dueno, () => db.query(`select public.app_config_guardar_secreto('CFG_GT', 'guia_transporte.crear', 'corto')`))).rejects.toThrow(/incompleto/);
      let d = await como(dueno, lista);
      expect(d!.cuentas.find((x) => x.slug === 'CFG_GT')!.secretos).toEqual(['guia_transporte.tracking']);
      expect(d!.cuentas.find((x) => x.slug === 'CFG_GT_CO')!.secretos).toEqual(['guia_transporte.crear']);
      expect(JSON.stringify(d)).not.toContain(SECRETO);
      const b = await como(dueno, () => db.query<{ n: number }>(`select public.app_config_borrar_secretos('CFG_GT') n`));
      expect(b.rows[0]!.n).toBe(1);
      d = await como(dueno, lista);
      expect(d!.cuentas.find((x) => x.slug === 'CFG_GT')!.secretos).toEqual([]);
      expect(d!.cuentas.find((x) => x.slug === 'CFG_GT_CO')!.secretos).toEqual(['guia_transporte.crear']);
    });

    it('pausa y reactiva una cuenta', async () => {
      await como(dueno, () => db.query(`select public.app_config_activar_cuenta('CFG_GT', false)`));
      expect((await db.query<{ activa: boolean }>(`select activa from public.effi_accounts where slug = 'CFG_GT'`)).rows[0]!.activa).toBe(false);
      await como(dueno, () => db.query(`select public.app_config_activar_cuenta('CFG_GT', true)`));
      await expect(como(dueno, () => db.query(`select public.app_config_activar_cuenta('NO_EXISTE_CO', true)`))).rejects.toThrow(/desconocida/);
    });

    it('elimina una cuenta con sus datos y llaves; solo el dueño y con el código escrito', async () => {
      await db.exec(`
        insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('BORRAR_CO', 'Para borrar', 'tienda', 'CO', 'COP', 77);
        insert into public.effi_guias (cuenta, empresa, sucursal, id, guia) values ('BORRAR_CO', 77, 1, 1, 'B1'), ('BORRAR_CO', 77, 1, 2, 'B2');
        insert into public.effi_wallet (cuenta, id, t_movimiento, valor) values ('BORRAR_CO', 1, 1, 100);
        select vault.create_secret('llave-de-prueba', 'effi_api_key_BORRAR_CO');
      `);
      const borrar = (conf: string) => db.query<{ r: { filas: number } }>(`select public.app_config_eliminar_cuenta('BORRAR_CO', $1) r`, [conf]);
      await expect(como('00000000-0000-0000-0000-000000000002', () => borrar('BORRAR_CO'))).rejects.toThrow(/Solo el dueño/);
      await expect(como(dueno, () => borrar('otra cosa'))).rejects.toThrow(/escribe el código/);
      await expect(como(dueno, () => db.query(`select public.app_config_eliminar_cuenta('NO_EXISTE_CO', 'NO_EXISTE_CO')`))).rejects.toThrow(/desconocida/);
      const antes = (await db.query<{ n: number }>(`select count(*)::int n from public.effi_guias where cuenta <> 'BORRAR_CO'`)).rows[0]!.n;
      const r = await como(dueno, () => borrar('BORRAR_CO'));
      expect(Number(r.rows[0]!.r.filas)).toBeGreaterThanOrEqual(3);
      const q = async (sql: string) => (await db.query<{ n: number }>(sql)).rows[0]!.n;
      expect(await q(`select count(*)::int n from public.effi_accounts where slug = 'BORRAR_CO'`)).toBe(0);
      expect(await q(`select count(*)::int n from public.effi_guias where cuenta = 'BORRAR_CO'`)).toBe(0);
      expect(await q(`select count(*)::int n from public.effi_wallet where cuenta = 'BORRAR_CO'`)).toBe(0);
      expect(await q(`select count(*)::int n from vault.secrets where name = 'effi_api_key_BORRAR_CO'`)).toBe(0);
      expect(await q(`select count(*)::int n from public.effi_guias where cuenta <> 'BORRAR_CO'`)).toBe(antes);
      expect(await q(`select count(*)::int n from public.effi_accounts where slug = 'CFG_GT'`)).toBe(1);
    });

    it('guarda la dirección de las funciones y la deja lista para los trabajos programados', async () => {
      await db.exec(`delete from vault.secrets where name = 'effi_functions_url'`);
      expect((await como(dueno, lista))!.funciones_listas).toBe(false);
      await expect(como(dueno, () => db.query(`select public.app_config_guardar_funciones_url('http://inseguro.example')`))).rejects.toThrow(/inválida/);
      await como(dueno, () => db.query(`select public.app_config_guardar_funciones_url('https://ejemplo.supabase.co/')`));
      expect((await como(dueno, lista))!.funciones_listas).toBe(true);
      const r = await db.query<{ u: string }>(`select public.effi_functions_url() u`);
      expect(r.rows[0]!.u).toBe('https://ejemplo.supabase.co/functions/v1/');
    });
  });

  describe('primer registro (app_hay_dueno)', () => {
    it('la puede consultar cualquiera, sin sesión, y dice si ya hay dueño', async () => {
      const r = await db.query<{ anon: boolean; hay: boolean }>(`
        select has_function_privilege('anon', 'public.app_hay_dueno()', 'execute') anon, public.app_hay_dueno() hay`);
      expect(r.rows[0]).toEqual({ anon: true, hay: true });
    });
  });

  describe('permisos de la API sin depender de la configuración del proyecto', () => {
    it('las tablas de public quedan accesibles a authenticated (el acceso real lo decide RLS)', async () => {
      const r = await db.query<{ sin: number }>(`
        select count(*)::int sin from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r' and not has_table_privilege('authenticated', c.oid, 'select')
          and c.relname not in ('conector_claves', 'effi_webhook_pendientes', 'app_ajustes')`); // esas tablas son solo del servidor, a propósito
      expect(r.rows[0]!.sin).toBe(0);
    });
    it('las vistas materializadas internas siguen cerradas para la API', async () => {
      const r = await db.query<{ a: boolean; b: boolean }>(`
        select has_table_privilege('authenticated', 'public.effi_mv_dia_dim', 'select') a,
               has_table_privilege('anon', 'public.effi_mv_guia_wallet', 'select') b`);
      expect(r.rows[0]).toEqual({ a: false, b: false });
    });
  });

  describe('avisos en vivo de cualquier evento de Effi', () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    const lista = async () =>
      (await db.query<{ d: { cuentas: { slug: string; secretos: string[]; pendientes: Record<string, string> }[] } }>(`select public.app_config_lista() d`)).rows[0]!.d;
    const cuenta = async () => (await como(dueno, lista)).cuentas.find((c) => c.slug === 'CFG_GT_CO')!;

    it('un evento sin secreto queda anotado como pendiente (solo lo anota el servidor)', async () => {
      await db.exec(`select public.effi_webhook_pendiente('CFG_GT_CO', 'cliente.crear'); select public.effi_webhook_pendiente('CFG_GT_CO', 'cliente.crear');`);
      await db.exec(`select public.effi_webhook_pendiente('CFG_GT_CO', 'NO VALIDO'); select public.effi_webhook_pendiente('NO_EXISTE_CO', 'cliente.crear');`);
      const r = await db.query<{ n: number; veces: number }>(`select count(*)::int n, max(veces)::int veces from public.effi_webhook_pendientes`);
      expect(r.rows[0]).toEqual({ n: 1, veces: 2 });
      expect(Object.keys((await cuenta()).pendientes)).toEqual(['cliente.crear']);
      await expect(como(otro, () => db.query(`select public.effi_webhook_pendiente('CFG_GT_CO', 'cliente.crear')`))).rejects.toThrow(/permission denied/);
      await expect(como(otro, () => db.query(`select * from public.effi_webhook_pendientes`))).rejects.toThrow(/permission denied/);
    });

    it('al guardar su secreto deja de estar pendiente, y se puede quitar', async () => {
      await como(dueno, () => db.query(`select public.app_config_guardar_secreto('CFG_GT_CO', 'cliente.crear', $1)`, ['b'.repeat(64)]));
      let c = await cuenta();
      expect(c.pendientes).toEqual({});
      expect(c.secretos).toContain('cliente.crear');
      await expect(como(otro, () => db.query(`select public.app_config_quitar_evento('CFG_GT_CO', 'cliente.crear')`))).rejects.toThrow(/Solo el dueño/);
      await como(dueno, () => db.query(`select public.app_config_quitar_evento('CFG_GT_CO', 'cliente.crear')`));
      c = await cuenta();
      expect(c.secretos).not.toContain('cliente.crear');
      expect(c.secretos).toContain('guia_transporte.crear');
    });

    it('no acepta más de 300 eventos distintos por cuenta', async () => {
      await db.exec(`insert into public.effi_webhook_pendientes (cuenta, evento)
        select 'CFG_GT_CO', 'x.' || translate(i::text, '0123456789', 'abcdefghij') from generate_series(1, 300) i`);
      await db.exec(`select public.effi_webhook_pendiente('CFG_GT_CO', 'otro.evento')`);
      const r = await db.query<{ n: number }>(`select count(*)::int n from public.effi_webhook_pendientes where cuenta = 'CFG_GT_CO'`);
      expect(r.rows[0]!.n).toBe(300);
      await db.exec(`delete from public.effi_webhook_pendientes`);
    });
  });

  describe('entrada libre (panel sin login)', () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    const libre = '00000000-0000-0000-0000-0000000000aa';
    const estado = async () => (await db.query<{ v: boolean }>(`select public.app_entrada_libre() v`)).rows[0]!.v;

    it('viene encendida y cualquiera puede consultarla, pero nadie lee ni cambia el ajuste directamente', async () => {
      expect(await como(null, estado)).toBe(true);
      const r = await db.query<{ a: boolean }>(`select has_function_privilege('anon', 'public.app_entrada_libre()', 'execute') a`);
      expect(r.rows[0]!.a).toBe(true);
      await expect(como(otro, () => db.query(`select * from public.app_ajustes`))).rejects.toThrow(/permission denied/);
      await expect(como(otro, () => db.query(`select public.app_config_entrada_libre(false)`))).rejects.toThrow(/Solo el dueño/);
      await expect(como(otro, () => db.query(`select public.app_entrada_libre_usuario('${otro}')`))).rejects.toThrow(/permission denied/);
    });

    it('el servidor deja como dueño solo al usuario compartido', async () => {
      await db.exec(`insert into auth.users (id, email) values ('${libre}', 'acceso-libre@effi-connect.invalid')`);
      const r = await db.query<{ a: boolean; b: boolean }>(`
        select public.app_entrada_libre_usuario('${libre}') a, public.app_entrada_libre_usuario('${otro}') b`);
      expect(r.rows[0]).toEqual({ a: true, b: false });
      const u = await db.query<{ rol: string }>(`select rol from public.app_usuarios where user_id in ('${libre}', '${otro}') order by email`);
      expect(u.rows[0]!.rol).toBe('owner');
      expect(u.rows.filter((x) => x.rol === 'owner')).toHaveLength(1);
    });

    it('al apagarla el usuario compartido pierde el acceso y el servidor ya no lo promueve', async () => {
      await como(dueno, () => db.query(`select public.app_config_entrada_libre(false)`));
      expect(await como(null, estado)).toBe(false);
      const u = await db.query<{ rol: string; activo: boolean }>(`select rol, activo from public.app_usuarios where user_id = '${libre}'`);
      expect(u.rows[0]).toEqual({ rol: 'rechazado', activo: false });
      expect((await db.query<{ a: boolean }>(`select public.app_entrada_libre_usuario('${libre}') a`)).rows[0]!.a).toBe(false);
      await como(dueno, () => db.query(`select public.app_config_entrada_libre(true)`));
      expect(await estado()).toBe(true);
    });
  });
  describe('fidelización', () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    const modo = async () => (await db.query<{ v: string }>(`select public.app_fidelizacion_modo() v`)).rows[0]!.v;

    it('viene oculta y solo el dueño cambia qué módulos se ven', async () => {
      expect(await como(otro, modo)).toBe('oculto');
      await expect(como(otro, () => db.query(`select public.app_config_fidelizacion('solo')`))).rejects.toThrow(/Solo el dueño/);
      await expect(como(dueno, () => db.query(`select public.app_config_fidelizacion('todo')`))).rejects.toThrow(/no válida/);
      await como(dueno, () => db.query(`select public.app_config_fidelizacion('solo')`));
      expect(await como(otro, modo)).toBe('solo');
      await como(dueno, () => db.query(`select public.app_config_fidelizacion('oculto')`));
    });

    it('los datos los lee y los guarda quien tiene el módulo; los demás no ven nada', async () => {
      const guardar = (v: string) => db.query(`insert into public.fide_datos (clave, valor) values ('reglas', $1::jsonb)
        on conflict (clave) do update set valor = excluded.valor returning clave`, [v]);
      await como(dueno, () => guardar('{"ventana":6}'));
      await como(dueno, () => guardar('{"ventana":3}'));
      const ver = () => db.query<{ valor: { ventana: number } }>(`select valor from public.fide_datos`);
      expect((await como(dueno, ver)).rows[0]!.valor.ventana).toBe(3);
      await db.exec(`update public.app_usuarios set rol = 'empleado', activo = true where user_id = '${otro}'`);
      expect((await como(otro, ver)).rows).toHaveLength(0);
      await expect(como(otro, () => guardar('{"ventana":1}'))).rejects.toThrow(/row-level security/);
      await expect(como(dueno, () => db.query(`insert into public.fide_datos (clave, valor) values ('otra', '{}')`))).rejects.toThrow(/check/);
      const anon = await db.query<{ a: boolean }>(`select has_table_privilege('anon', 'public.fide_datos', 'select') a`);
      expect(anon.rows[0]!.a).toBe(false);
    });
  });
  // Supabase carga "safeupdate" para la API: un UPDATE o DELETE sin WHERE falla en producción aunque aquí pase.
  it('ninguna función de public actualiza o borra sin WHERE', async () => {
    const r = await db.query<{ proname: string; prosrc: string }>(`
      select proname, prosrc from pg_proc where pronamespace = 'public'::regnamespace and prokind = 'f'`);
    const malas = r.rows.filter((f) => f.prosrc.replace(/--[^\n]*/g, '').split(';')
      .some((q) => /^\s*(update|delete\s+from)\s/i.test(q) && !/\bwhere\b/i.test(q))).map((f) => f.proname);
    expect(malas).toEqual([]);
  });
  it('conciliación: la bitácora de comprobantes la escribe el servidor y solo la ve el dueño', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    const cuenta = (await db.query<{ slug: string }>(`select slug from public.effi_accounts limit 1`)).rows[0]!.slug;
    await db.query(`select public.conc_registrar($1, 'dueno@example.com', 4, 1, 213, 24900, true, 'Comprobante creado', '{}'::jsonb)`, [cuenta]);
    const ver = () => db.query<{ valor: string }>(`select valor from public.conc_ingresos`);
    expect((await como(dueno, ver)).rows).toHaveLength(1);
    expect((await como(otro, ver)).rows).toHaveLength(0);
    await expect(como(dueno, () => db.query(`insert into public.conc_ingresos (cuenta, t_trans, sucursal, id_trans, valor, ok) values ($1, 4, 1, 1, 1, true)`, [cuenta]))).rejects.toThrow(/permission denied/);
    await expect(como(dueno, () => db.query(`select public.conc_registrar($1, null, 4, 1, 1, 1, true, null, null)`, [cuenta]))).rejects.toThrow(/permission denied/);
  });
  it('conciliación: el dueño marca y devuelve ventas conciliadas; los demás no', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    const cuenta = (await db.query<{ slug: string }>(`select slug from public.effi_accounts limit 1`)).rows[0]!.slug;
    const marcar = (v: string, si: boolean) => db.query<{ n: number }>(`select public.conc_marcar($1, $2::jsonb, $3) n`, [cuenta, v, si]);
    const dos = '[{"t":4,"sucursal":1,"id":10},{"t":1,"sucursal":2,"id":11}]';
    expect((await como(dueno, () => marcar(dos, true))).rows[0]!.n).toBe(2);
    expect((await como(dueno, () => marcar(dos, true))).rows[0]!.n).toBe(0); // repetir no duplica
    const ver = () => db.query<{ id_trans: string }>(`select id_trans from public.conc_conciliadas order by id_trans`);
    expect((await como(dueno, ver)).rows.map((r) => Number(r.id_trans))).toEqual([10, 11]);
    expect((await como(otro, ver)).rows).toHaveLength(0);
    await expect(como(otro, () => marcar(dos, true))).rejects.toThrow(/Solo el dueño/);
    await expect(como(dueno, () => db.query(`delete from public.conc_conciliadas where true`))).rejects.toThrow(/permission denied/);
    expect((await como(dueno, () => marcar('[{"t":4,"sucursal":1,"id":10}]', false))).rows[0]!.n).toBe(1);
    expect((await como(dueno, ver)).rows.map((r) => Number(r.id_trans))).toEqual([11]);
  });
  it('panel de operación: dinero en la calle y productos repartidos por unidades', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    await db.exec(`
      insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('T_OPE', 'Tienda operación', 'tienda', 'CO', 'COP', 91);
      insert into public.effi_guias (cuenta, empresa, sucursal, id, guia, fecha_trans, est_guia_efficommerce, recaudo, valor_recaudo, contenido, fecha_recaudo) values
        ('T_OPE', 91, 1, 1, 'OP1', '2026-03-10 15:00+00', 4, true, 100000, '2 * Crema A. 1 * Gel B.', '2026-03-12 15:00+00'),
        ('T_OPE', 91, 1, 2, 'OP2', '2026-03-10 15:00+00', 4, true, 50000, '1 * Crema A.', null),
        ('T_OPE', 91, 1, 3, 'OP3', '2026-03-10 15:00+00', 2, true, 70000, 'Gel B', null);
      insert into public.effi_wallet (cuenta, id, t_movimiento, valor, guia_inicial, vigente) values
        ('T_OPE', 1, 1, 90000, 'OP1', true), ('T_OPE', 2, 13, -30000, 'OP1', true), ('T_OPE', 3, 7, -12000, 'OP1', true);
      refresh materialized view public.effi_mv_guia_wallet;
    `);
    const q = () => db.query<{ p: { calle: { sin_liquidar: number; en_camino: number; total: number; n_sin_liquidar: number } | null; productos: { producto: string; guias: number; unidades: number; recaudo: number; utilidad: number; entregadas: number }[] } }>(
      `select public.operacion_panel('T_OPE', '2026-03-01', '2026-03-31') p`);
    const p = (await como(dueno, q)).rows[0]!.p;
    expect(Number(p.calle!.sin_liquidar)).toBe(50000);
    expect(p.calle!.n_sin_liquidar).toBe(1);
    expect(Number(p.calle!.en_camino)).toBe(70000);
    expect(Number(p.calle!.total)).toBe(120000);
    const crema = p.productos.find((x) => x.producto === 'CREMA A')!;
    const gel = p.productos.find((x) => x.producto === 'GEL B')!;
    expect(p.productos).toHaveLength(2);
    expect([crema.guias, Number(crema.unidades), crema.entregadas]).toEqual([2, 3, 2]);
    expect(Number(crema.recaudo)).toBe(60000); // 2 de 3 unidades de OP1
    expect(Number(crema.utilidad)).toBe(32000); // (90000 − 30000 − 12000) × 2/3
    expect([gel.guias, Number(gel.unidades)]).toEqual([2, 2]);
    expect(Number(gel.utilidad)).toBe(16000);
    // Como en la ficha del artículo en Effi: precio y costo con IVA, y el % de utilidad es sobre el precio de venta.
    const ficha = (await db.query<{ p: string }>(`select round((55042.02 * 1.19 - public.costo_con_iva(0, 0, 24285.71, 19, 'CO')) / (55042.02 * 1.19) * 100, 2) p`)).rows[0]!.p;
    expect(Number(ficha)).toBe(55.88);
    // OP1 ya trae el costo de la wallet. Una guía de mercancía propia toma el del artículo, con IVA; sin costo no hay utilidad.
    await db.exec(`
      insert into public.inv_articulos (cuenta, id, descripcion, compras, costo_ultimo, iva) values ('T_OPE', 1, 'Olla 1.8L', true, 10000, 19), ('T_OPE', 2, 'Vaso', true, 1000, 5);
      insert into public.effi_guias (cuenta, empresa, sucursal, id, guia, fecha_trans, est_guia_efficommerce, recaudo, valor_recaudo, contenido, fecha_recaudo) values
        ('T_OPE', 91, 1, 4, 'OP4', '2026-04-10 15:00+00', 4, true, 50000, '2 * Olla 1.8L. 1 * Vaso. 1 * FLETE.', '2026-04-12 15:00+00'),
        ('T_OPE', 91, 1, 5, 'OP5', '2026-04-10 15:00+00', 4, true, 9000, '1 * Taza.', '2026-04-12 15:00+00'),
        ('T_OPE', 91, 1, 6, 'OP6', '2026-04-10 15:00+00', 4, true, 9000, '1 * Vaso.', null);
      insert into public.effi_wallet (cuenta, id, t_movimiento, valor, guia_inicial, vigente) values
        ('T_OPE', 4, 1, 50000, 'OP4', true), ('T_OPE', 5, 7, -5000, 'OP4', true), ('T_OPE', 6, 1, 9000, 'OP5', true);
      refresh materialized view public.effi_mv_guia_wallet;
    `);
    const abril = (f: string) => como(dueno, () => db.query<{ p: any }>(`select public.${f}('T_OPE', '2026-04-01', '2026-04-30') p`)).then((r) => r.rows[0]!.p);
    const pa = (await abril('operacion_panel')).productos.map((x: any) => [x.producto, Number(x.costo), x.utilidad == null ? null : Math.round(Number(x.utilidad)), x.falta_costo]);
    expect(pa).toEqual(expect.arrayContaining([['OLLA 1.8L', 23800, 6200, false], ['TAZA', 0, null, true], ['VASO', 1050, 13950, false]]));
    expect(pa).toHaveLength(3);
    const ut = await abril('kpi_utilidad');
    expect(Number(ut.pyg_total)).toBe(29150); // 59.000 − flete 5.000 − 24.850; OP6 aún no se paga, no resta
    expect(ut.sin_costo).toBe(1);
    const de = (await abril('kpi_despacho')).entregado;
    expect([Number(de.costo), de.costo_estimadas]).toEqual([25900, 1]);
    expect((await abril('kpi_pendientes')).inconsistencias.find((x: any) => x.guia === 'OP6').costo).toBe(1050);
    const inf = (await como(dueno, () => db.query<{ i: { ciudades: { guias: number }[]; fletes: { transp: string; flete: number; n_flete: number }[]; prod_ciudad: { producto: string; guias: number; unidades: number }[] } }>(
      `select public.operacion_informes('T_OPE', '2026-03-01', '2026-03-31') i`))).rows[0]!.i;
    expect(inf.ciudades).toHaveLength(1);
    expect(inf.ciudades[0]!.guias).toBe(3);
    expect([Number(inf.fletes[0]!.flete), inf.fletes[0]!.n_flete]).toEqual([12000, 1]);
    expect(inf.prod_ciudad.map((x) => [x.producto, x.guias, Number(x.unidades)]).sort()).toEqual([['Crema A', 2, 3], ['Gel B', 2, 2]]);
    expect((await como(otro, () => db.query<{ n: number }>(`select jsonb_array_length(public.operacion_informes('T_OPE', '2026-03-01', '2026-03-31') -> 'ciudades') n`))).rows[0]!.n).toBe(0);
    const ajeno = (await como(otro, q)).rows[0]!.p;
    expect(ajeno.productos).toHaveLength(0);
    expect(Number(ajeno.calle!.total)).toBe(0);
  });
  it('pedidos: la bitácora la escribe el servidor y solo la ve el dueño', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    const cuenta = (await db.query<{ slug: string }>(`select slug from public.effi_accounts limit 1`)).rows[0]!.slug;
    await db.query(`select public.ped_registrar($1, 'dueno@example.com', 'remision', 1, 7, 'Envía', true, 'Guía creada 123', '{}'::jsonb)`, [cuenta]);
    const ver = () => db.query(`select mensaje from public.ped_registro`);
    expect((await como(dueno, ver)).rows).toHaveLength(1);
    expect((await como(otro, ver)).rows).toHaveLength(0);
    await expect(como(dueno, () => db.query(`select public.ped_registrar($1, null, 'remision', 1, 1, null, true, null, null)`, [cuenta]))).rejects.toThrow(/permission denied/);
  });
  it('compras por foto: llaves solo del dueño, nunca se devuelven, y el catálogo lo escribe el servidor', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    await db.query("insert into auth.users (id, email) values ($1, 'dueno@example.com'), ($2, 'sin@example.com') on conflict (id) do nothing", [dueno, otro]);
    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('COMPRAS_GT', 'Compras de prueba', 'tienda', 'GT', 'GTQ', 9) on conflict (slug) do nothing`);
    const cuenta = 'COMPRAS_GT';
    const LLAVE = 'llave-de-prueba-0123456789-abcdef';
    await expect(como(otro, () => db.query(`select public.app_config_guardar_gemini($1)`, [LLAVE]))).rejects.toThrow(/Solo el dueño/);
    expect((await como(otro, () => db.query<{ d: unknown }>(`select public.app_config_compras_estado() d`))).rows[0]!.d).toBeNull();
    await como(dueno, () => db.query(`select public.app_config_guardar_gemini($1)`, [LLAVE]));
    await como(dueno, () => db.query(`select public.app_config_guardar_llave_compras($1, $2)`, [cuenta, LLAVE]));
    await expect(como(dueno, () => db.query(`select public.app_config_guardar_gemini('corta')`))).rejects.toThrow(/incompleta/);
    const est = (await como(dueno, () => db.query<{ d: string }>(`select public.app_config_compras_estado()::text d`))).rows[0]!.d;
    expect(est).not.toContain(LLAVE);
    expect(JSON.parse(est).gemini).toBe(true);
    for (const f of ['compras_llaves(text)', 'compras_registrar(text, text, text, boolean, text, numeric, text, jsonb)', 'inv_guardar_articulos(text, jsonb, int, int, boolean)']) {
      const r = await db.query<{ a: boolean; b: boolean }>(`select has_function_privilege('authenticated', 'public.${f}', 'execute') a, has_function_privilege('anon', 'public.${f}', 'execute') b`);
      expect(r.rows[0]).toEqual({ a: false, b: false });
    }
    const filas = JSON.stringify([{ id: 7, referencia: 'R7', descripcion: 'Taza blanca', compras: true, impuestos: [1], codigos: [], stock_bodegas: [] }]);
    await db.query(`select public.inv_guardar_articulos($1, $2::jsonb, 1, 1, true)`, [cuenta, filas]);
    const ver = () => db.query(`select id from public.inv_articulos where cuenta = '${cuenta}'`);
    expect((await como(dueno, ver)).rows).toHaveLength(1);
    expect((await como(otro, ver)).rows).toHaveLength(0);
    const llaves = (await db.query<{ gemini: string; effi_compras: boolean }>(`select * from public.compras_llaves($1)`, [cuenta])).rows[0];
    if (llaves) { expect(llaves.gemini).toBe(LLAVE); expect(llaves.effi_compras).toBe(true); }
    await como(dueno, () => db.query(`select public.app_config_guardar_llave_compras($1, '')`, [cuenta]));
    expect((await db.query(`select 1 from vault.secrets where name = $1`, [`effi_api_key_compras_${cuenta}`])).rows).toHaveLength(0);
  });
  it('conector de Lucid Bot: llave y clave solo del dueño, y solo entra quien trae la clave vigente', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    await db.query("insert into auth.users (id, email) values ($1, 'dueno@example.com'), ($2, 'sin@example.com') on conflict (id) do nothing", [dueno, otro]);
    const LLAVE = 'llave-lucid-de-prueba-0123456789';
    const crear = async () => (await como(dueno, () => db.query<{ c: string }>(`select public.app_config_lucid_crear_clave() c`))).rows[0]!.c;
    const entrar = async (c: string) => (await db.query<{ api_key: string | null }>(`select * from public.lucid_bot_entrar($1)`, [c])).rows;
    const estado = (u: string) => como(u, () => db.query<{ d: any }>(`select public.app_config_lucid_estado() d`)).then((r) => r.rows[0]!.d);
    await expect(como(otro, () => db.query(`select public.app_config_guardar_lucid_bot($1)`, [LLAVE]))).rejects.toThrow(/Solo el dueño/);
    await expect(como(otro, () => db.query(`select public.app_config_lucid_crear_clave()`))).rejects.toThrow(/Solo el dueño/);
    await expect(como(dueno, () => db.query(`select public.app_config_guardar_lucid_bot('con espacios dentro')`))).rejects.toThrow(/incompleta/);
    expect(await estado(otro)).toBeNull();
    expect(await entrar('')).toHaveLength(0);
    const una = await crear();
    expect(una).toMatch(/^mc_[0-9a-f]{64}$/);
    expect(await entrar(una)).toEqual([{ api_key: null }]);
    await como(dueno, () => db.query(`select public.app_config_guardar_lucid_bot($1)`, [LLAVE]));
    expect(await entrar(una)).toEqual([{ api_key: LLAVE }]);
    const e = await estado(dueno);
    expect(e).toMatchObject({ llave: true });
    expect(e.clave_usada_en).toBeTruthy();
    expect(JSON.stringify(e)).not.toContain(LLAVE);
    const dos = await crear();
    expect(await entrar(una)).toHaveLength(0);
    expect(await entrar(dos)).toEqual([{ api_key: LLAVE }]);
    await expect(como(dueno, () => db.query(`select * from public.conector_claves`))).rejects.toThrow(/permission denied/);
    await expect(como(dueno, () => db.query(`select * from public.lucid_bot_entrar($1)`, [dos]))).rejects.toThrow(/permission denied/);
    await como(dueno, () => db.query(`select public.app_config_guardar_lucid_bot('')`));
    expect(await entrar(dos)).toEqual([{ api_key: null }]);
  });
  it('pauta: solo el dueño pega el token, el gasto va a una sola tienda por país y se compara con lo entregado', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    await db.query("insert into auth.users (id, email) values ($1, 'dueno@example.com'), ($2, 'sin@example.com') on conflict (id) do nothing", [dueno, otro]);
    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id, created_at) values
      ('PAUTA_A_DO', 'Pauta A', 'tienda', 'DO', 'DOP', 21, '2020-01-01'), ('PAUTA_B_DO', 'Pauta B', 'tienda', 'DO', 'DOP', 22, '2020-01-02')`);
    const token = 'EA' + 'x1'.repeat(40);
    await expect(como(otro, () => db.query(`select public.app_config_guardar_meta($1)`, [token]))).rejects.toThrow(/Solo el dueño/);
    await expect(como(otro, () => db.query(`select public.app_config_meta_tienda('PAUTA_B_DO')`))).rejects.toThrow(/Solo el dueño/);
    await expect(como(dueno, () => db.query(`select public.app_config_guardar_meta('otra-cosa')`))).rejects.toThrow(/no parece la llave/);
    await como(dueno, () => db.query(`select public.app_config_guardar_meta($1)`, [token]));
    const estado = (u: string) => como(u, () => db.query<{ d: any }>(`select public.app_config_meta_estado() d`)).then((r) => r.rows[0]!.d);
    expect(await estado(otro)).toBeNull();
    const e = await estado(dueno);
    expect(e.token).toBe(true);
    expect(JSON.stringify(e)).not.toContain(token);

    const guardar = () => db.query(`select public.meta_guardar($1::jsonb, '{Ads}', '2026-10-01', '2026-10-31')`,
      [JSON.stringify([{ pais: 'DO', fecha: '2026-10-05', cuenta_ads: 'Ads', campana: 'C', monto_cop: 1000 }])]);
    const gasto = async () => (await db.query<{ cuenta: string; m: number }>(`select cuenta, monto_cop::int m from public.app_publicidad_diaria where cuenta_ads = 'Ads'`)).rows;
    await guardar();
    expect(await gasto()).toEqual([{ cuenta: 'PAUTA_A_DO', m: 1000 }]);
    await como(dueno, () => db.query(`select public.app_config_meta_tienda('PAUTA_B_DO')`));
    expect(await gasto()).toEqual([{ cuenta: 'PAUTA_B_DO', m: 1000 }]);
    await guardar();
    expect(await gasto()).toEqual([{ cuenta: 'PAUTA_B_DO', m: 1000 }]);

    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id, tz_offset_min) values ('NETA_CO', 'Neta', 'tienda', 'CO', 'COP', 23, -300);
      insert into public.app_publicidad_diaria (cuenta, fecha, cuenta_ads, monto_cop) values ('NETA_CO', '2026-10-05', 'AdsCO', 30000);
      insert into public.effi_guias (cuenta, empresa, sucursal, id, guia, fecha_trans, est_guia_efficommerce, valor_recaudo, recaudo, vigente, fecha_anular) values
        ('NETA_CO', 1, 1, 1, 'n1', '2026-10-03 15:00Z', 4, 100000, true, true, null), ('NETA_CO', 1, 1, 2, 'n2', '2026-10-04 15:00Z', 4, 50000, true, true, null),
        ('NETA_CO', 1, 1, 3, 'n3', '2026-10-04 15:00Z', 5, 90000, true, true, null), ('NETA_CO', 1, 1, 4, 'n4', '2026-10-04 15:00Z', 4, 90000, true, true, now()),
        ('NETA_CO', 1, 1, 5, 'n5', '2026-11-02 15:00Z', 4, 70000, true, true, null)`);
    const estados = (await db.query<{ e: string }>(`select estado_u e from public.v_guias where cuenta = 'NETA_CO' order by id`)).rows.map((r) => r.e);
    expect(estados.slice(0, 3)).toEqual(['ENTREGADO', 'ENTREGADO', 'DEVOLUCION']);
    const filas = (await db.query<{ d: any[] }>(`select public.pauta_neta('{NETA_CO}', '2026-10-01', '2026-11-30') d`)).rows[0]!.d;
    expect(filas.map((f) => f.mes)).toEqual(['2026-11', '2026-10']);
    expect(filas[1]).toMatchObject({ despachadas: 3, entregadas: 2, devueltas: 1, venta_neta: 150000, pauta: 30000, pauta_por_entregado: 15000, queda: 120000 });
    expect(filas[0]).toMatchObject({ entregadas: 1, pauta: null, queda: null });

    await db.exec(`insert into public.meta_cuentas_ads (id, nombre) values ('77', 'AdsCO')`);
    await db.query(`select public.meta_guardar_anuncios($1::jsonb, '77', '2026-10-01', '2026-10-31')`,
      [JSON.stringify([{ fecha: '2026-10-05', anuncio_id: '9', anuncio: 'Uno', gasto_cop: 30000, chats: 10 }])]);
    const neta = (u: string) => como(u, () => db.query<{ d: any }>(`select public.publicidad_neta('{NETA_CO}', '2026-10-01', '2026-10-31') d`)).then((r) => r.rows[0]!.d);
    // Una campaña de la tienda física sale aparte y se puede devolver a internet.
    await db.query(`select public.meta_guardar_anuncios($1::jsonb, '77', '2026-10-06', '2026-10-06')`, [JSON.stringify([{ fecha: '2026-10-06', anuncio_id: '10', anuncio: 'Dos', campana: 'Local', gasto_cop: 8000, chats: 0 }])]);
    await db.exec(`insert into public.app_publicidad_diaria (cuenta, fecha, cuenta_ads, monto_cop) values ('NETA_CO', '2026-10-06', 'AdsCO', 8000);
      insert into public.app_publicidad_campanas (cuenta, fecha, cuenta_ads, campana, monto_cop) values ('NETA_CO', '2026-10-06', 'AdsCO', 'Local', 8000)`);
    const octubre = async () => (await db.query<{ d: any[] }>(`select public.pauta_neta('{NETA_CO}', '2026-10-01', '2026-10-31') d`)).rows[0]!.d[0];
    const marcar = (u: string, c: string, si: boolean) => como(u, () => db.query(`select public.app_marcar_pauta_tienda($1, $2)`, [c, si]));
    await expect(marcar(otro, 'Local', true)).rejects.toThrow(/Solo el dueño/);
    await expect(marcar(dueno, 'Nada', true)).rejects.toThrow(/no existe/);
    expect(await octubre()).toMatchObject({ pauta: 38000, pauta_tienda: 0 });
    await marcar(dueno, 'Local', true);
    expect(await octubre()).toMatchObject({ pauta: 30000, pauta_tienda: 8000, queda: 120000 });
    for (const f of [`ventas_internet('NETA_CO', '2026-10-01', '2026-10-31')`, `pedidos_ganancia('NETA_CO', '2026-10-01', '2026-10-31')`]) {
      expect((await db.query<{ d: any }>(`select public.${f} d`)).rows[0]!.d.resumen).toMatchObject({ pauta: 30000, pauta_tienda: [{ campana: 'Local', gasto: 8000 }] });
    }
    expect((await db.query<{ d: any }>(`select public.ventas_internet('NETA_CO', '2026-10-06', '2026-10-06') d`)).rows[0]!.d.resumen.pauta).toBe(0);
    await marcar(dueno, 'Local', false);
    expect(await octubre()).toMatchObject({ pauta: 38000, pauta_tienda: 0 });
    expect((await neta(dueno)).anuncios[0]).toMatchObject({ anuncio: 'Uno', gasto: 30000, chats: 10, por_chat: 3000 });
    expect(await neta(otro)).toBeNull();
    const tg = async (c: string) => (await db.query<{ d: any }>(`select public.tg_pauta($1, '2026-10-05') d`, [c])).rows[0]!.d;
    expect(await tg('PAUTA_A_DO')).toBeNull(); // no paga la pauta de su país
    expect((await tg('PAUTA_B_DO')).falla).toBe(true); // todavía no hay revisión
    await db.query(`select public.meta_anotar(null)`);
    expect((await tg('PAUTA_B_DO'))).toMatchObject({ falla: false });
    for (const f of [`pauta_neta('{NETA_CO}', '2026-10-01', '2026-10-31')`, `pauta_para_conector('2026-10-01', '2026-10-31')`, `meta_historial()`]) {
      await expect(como(dueno, () => db.query(`select public.${f}`))).rejects.toThrow(/permission denied/);
    }
    await como(dueno, () => db.query(`select public.app_config_guardar_meta('')`));
    expect((await estado(dueno)).token).toBe(false);
  });
  it('ventas por internet: cruza anuncio, guía, costo y pauta; clientes solo para el dueño', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    await db.query("insert into auth.users (id, email) values ($1, 'dueno@example.com'), ($2, 'sin@example.com') on conflict (id) do nothing", [dueno, otro]);
    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id, tz_offset_min) values ('WEB_CO', 'Web', 'tienda', 'CO', 'COP', 31, -300);
      insert into public.effi_guias (cuenta, empresa, sucursal, id, guia, fecha_trans, est_guia_efficommerce, valor_recaudo, recaudo, vigente, contenido, nombre_ciudad_destinatario, nombre_transportadora, nombre_destinatario, telefonos_destinatario) values
        ('WEB_CO', 1, 5, 1, 'w0001', '2026-09-03 15:00Z', 4, 100000, true, true, '1 * Olla Uno.', 'Cali', 'Rápida', 'Ana Prueba', '+57 300 000 0001'),
        ('WEB_CO', 1, 5, 2, 'w0002', '2026-09-04 15:00Z', 5, 100000, true, true, '1 * OLLA  UNO.', 'Cali', 'Rápida', 'Ana P', '3000000001'),
        ('WEB_CO', 1, 5, 3, 'w0003', '2026-09-05 15:00Z', 4, 60000, true, true, '2 * Vaso.', 'Tunja', 'Lenta', 'Beto Prueba', '3000000002'),
        ('WEB_CO', 1, 5, 4, 'w0004', '2026-09-06 15:00Z', 2, 60000, true, true, '1 * Vaso.', 'Tunja', 'Lenta', 'Caro Prueba', '3000000003');
      insert into public.effi_wallet (cuenta, id, guia_inicial, t_movimiento, valor, vigente) values ('WEB_CO', 900001, 'w0001', 7, -10000, true), ('WEB_CO', 900002, 'w0002', 7, -10000, true), ('WEB_CO', 900003, 'w0002', 9, -8000, true);
      refresh materialized view public.effi_mv_guia_wallet;
      insert into public.meta_cuentas_ads (id, nombre) values ('88', 'AdsWeb');`);
    await db.query(`select public.meta_guardar_anuncios($1::jsonb, '88', '2026-09-01', '2026-09-30')`, [JSON.stringify([
      { fecha: '2026-09-03', anuncio_id: '111111111', anuncio: 'Olla video', gasto_cop: 20000, chats: 9 }, { fecha: '2026-09-03', anuncio_id: '222222222', anuncio: 'Sin ventas', gasto_cop: 5000, chats: 1 }])]);
    await db.query(`select public.lucid_anotar_contactos($1::jsonb)`, [JSON.stringify([
      { contacto_id: '1', pedido_en: '2026-09-03T00:00:00Z' }, { contacto_id: '1', pedido_en: '2026-09-01T00:00:00Z' }, { contacto_id: '2', pedido_en: '2026-09-04T00:00:00Z' }, { contacto_id: '3', pedido_en: null }, { contacto_id: 'x/y' }])]);
    const cola = async () => (await db.query<{ c: string }>(`select * from public.lucid_por_revisar(50) c`)).rows.map((r) => r.c).sort();
    expect(await cola()).toEqual(['1', '2', '3']);
    await db.query(`select public.lucid_guardar_pedidos($1::jsonb)`, [JSON.stringify([
      { contacto_id: '1', guia: 'w0001', anuncio_id: '111111111' }, { contacto_id: '2', guia: 'w0002', anuncio_id: '111111111' }, { contacto_id: '3', guia: 'w0003', anuncio_id: '' }])]);
    expect(await cola()).toEqual([]);

    const ver = async () => (await db.query<{ d: any }>(`select public.ventas_internet('WEB_CO', '2026-09-01', '2026-09-30') d`)).rows[0]!.d;
    let v = await ver();
    expect(v.resumen).toMatchObject({ pedidos: 4, entregados: 2, devueltos: 1, venta: 160000, costo_devoluciones: 18000, con_anuncio: 2, sin_anuncio: 1, fuera_de_lucid: 1, pauta: 25000, pauta_sin_pedidos: 5000 });
    expect(v.anuncios[0]).toMatchObject({ anuncio: 'Olla video', gasto: 20000, pedidos: 2, entregados: 1, devueltos: 1, venta: 100000, queda: null, falta_costo: true });
    expect(v.anuncios[1]).toMatchObject({ anuncio: 'Sin ventas', pedidos: 0, queda: -5000 });
    await db.exec(`insert into public.app_costos_producto (cuenta, producto, costo) values ('WEB_CO', 'OLLA UNO', 40000)`);
    v = await ver();
    expect(v.anuncios[0].queda).toBe(100000 - 28000 - 40000 - 20000);
    expect(v.productos.find((p: any) => p.producto === 'OLLA UNO')).toMatchObject({ pedidos: 2, unidades: 1, costo: 40000, pauta: 20000, queda: 12000 });
    expect(v.productos.find((p: any) => p.producto === 'VASO')).toMatchObject({ unidades: 2, queda: null });
    expect(v.devoluciones.find((d: any) => d.corte === 'ciudad' && d.nombre === 'Cali')).toMatchObject({ devueltos: 1, pct: 0.5, costo: 18000 });
    expect(v.devoluciones.find((d: any) => d.corte === 'mes')).toMatchObject({ nombre: '2026-09', pedidos: 4 });

    // La cadena: lo que falta para la cuenta completa, el paso donde se pierde y los pedidos por rescatar.
    expect(v.resumen).toMatchObject({ cobros: 28000, cobros_cerrados: 28000, costo: 40000, sin_costo: 1, chats: 10 });
    expect(v.anuncios.map((a: any) => a.paso)).toEqual(['esperar', 'esperar']);
    expect(v.productos.find((p: any) => p.producto === 'OLLA UNO')).toMatchObject({ chats: 9, cobros_cerrados: 28000, cobros_devueltos: 18000, paso: 'esperar' });
    const paso = async (...a: (number | boolean | null)[]) => (await db.query<{ p: string }>(`select public.paso_internet($1, $2, $3, $4, $5, $6, $7, $8) p`, a)).rows[0]!.p;
    expect(await paso(60000, 0, 0, 0, 0, 0, 0, false)).toBe('no_vende');
    expect(await paso(500000, 4, 0, 1, 0, 20000, 0, false)).toBe('pauta_cara'); // casi todo en camino, pero cada pedido ya costó 125.000
    expect(await paso(100000, 4, 0, 1, 0, 20000, 0, false)).toBe('esperar');
    expect(await paso(null, 9, 9, 0, 900000, 90000, 450000, false)).toBe('falta_pauta');
    expect(await paso(10000, 9, 9, 0, 900000, 90000, null, true)).toBe('falta_costo');
    expect(await paso(100000, 10, 10, 0, 1000000, 100000, 500000, false)).toBe('gana');
    expect(await paso(500000, 10, 10, 0, 1000000, 100000, 500000, false)).toBe('pauta_cara');
    expect(await paso(10000, 10, 10, 0, 500000, 100000, 500000, false)).toBe('precio');
    expect(await paso(500000, 10, 7, 3, 700000, 145000, 350000, false)).toBe('devoluciones');
    expect(await paso(10000, 10, 7, 3, 700000, 145000, 350000, false)).toBe('gana_devuelve');
    const sueltos = (filas: object[]) => db.query(`select public.lucid_guardar_sin_cerrar($1::jsonb)`, [JSON.stringify(filas)]);
    const suelto = (id: string, contacto_id: string, x: object = {}) => ({ oportunidad_id: id, contacto_id, motivo: 'sin_confirmar', producto: '1 x VASO', valor: 60000, creado_en: '2026-09-10T03:00:00Z', ...x });
    const lista = async () => (await db.query<{ d: any }>(`select public.sin_cerrar_internet('WEB_CO', '2026-09-01', '2026-09-30') d`)).rows[0]!.d;
    // El 1 compró antes (sigue por rescatar); el 3 ya tiene una guía posterior; el 9 repite y vale el último.
    await sueltos([suelto('1', '1'), suelto('2', '3', { creado_en: '2026-09-02T03:00:00Z' }), suelto('3', '9', { valor: 0, motivo: 'telefono' }), suelto('4', '9', { creado_en: '2026-09-08T03:00:00Z' })]);
    expect(await lista()).toEqual([
      { contacto_id: '1', motivo: 'sin_confirmar', producto: '1 x VASO', valor: 60000, dia: '2026-09-09', anuncio_id: '111111111' },
      { contacto_id: '9', motivo: 'telefono', producto: '1 x VASO', valor: null, dia: '2026-09-09', anuncio_id: null }]);
    await sueltos([suelto('1', '1')]);
    expect(await lista()).toHaveLength(1);
    expect((await db.query(`select count(*)::int n from public.lucid_sin_cerrar`)).rows).toEqual([{ n: 4 }]); // nada se borra

    await db.exec(`update public.effi_guias set fecha_trans = now() - interval '1 day' where cuenta = 'WEB_CO'`); // es la tienda con más guías recientes
    await db.exec(`update public.effi_accounts set recibe_meta = (slug = 'WEB_CO') where pais = 'CO' and tipo = 'tienda'`);
    const clientes = (q: string, b: string) => como(q, () => db.query<{ d: any }>(`select public.app_clientes_internet($1) d`, [b])).then((r) => r.rows[0]!.d);
    expect(await clientes(dueno, '')).toMatchObject({ total: 3, devolvieron: 1 });
    expect((await clientes(dueno, 'ana')).filas).toMatchObject([{ telefono: '3000000001', pedidos: 2, entregados: 1, devueltos: 1, compras: 100000 }]);
    expect(await clientes(otro, '')).toBeNull();
    const pantalla = (q: string) => como(q, () => db.query<{ d: any }>(`select public.app_ventas_internet('2020-01-01', '2030-01-01') d`)).then((r) => r.rows[0]!.d);
    expect(await pantalla(dueno)).toMatchObject({ cuenta: 'WEB_CO', sin_cerrar: [] }); // ahora sus guías son posteriores
    const tgCadena = (cta: string) => db.query<{ d: any }>(`select public.tg_cadena_internet('${cta}', (now() at time zone 'America/Bogota')::date) d`).then((r) => r.rows[0]!.d);
    expect(await tgCadena('WEB_CO')).toMatchObject({ sin_cerrar: { sin_confirmar: 0, no_subieron: 0, valor: 0 } });
    expect(await tgCadena('NETA_CO')).toBeNull();
    // Los consejos de la Consola se cruzan con el gasto de sus anuncios; el dueño manda sobre su estado y nada se borra.
    const consola = (x: object) => db.query(`select public.consola_guardar($1::jsonb)`, [JSON.stringify([{ clave: 'olla-sin-mensaje', titulo: 'T', hacer: 'H', anuncios: ['111111111'], ...x }])]);
    await consola({}); await consola({ clave: 'otro-consejo', anuncios: [], resuelto: true });
    expect((await tgCadena('WEB_CO')).consejos).toMatchObject([{ titulo: 'T', hacer: 'H', anuncios: ['111111111'] }]);
    const verConsola = (q: string) => como(q, () => db.query<{ d: any }>(`select public.app_consola_ver() d`)).then((r) => r.rows[0]!.d);
    expect(await verConsola(otro)).toBeNull();
    await expect(como(otro, () => db.query(`select public.app_consola_marcar('olla-sin-mensaje', 'resuelto')`))).rejects.toThrow(/Solo el dueño/);
    await como(dueno, () => db.query(`select public.app_consola_marcar('olla-sin-mensaje', 'descartado')`));
    await consola({ titulo: 'T2' }); // una lectura nueva no revive lo descartado
    expect((await verConsola(dueno)).find((c: any) => c.clave === 'olla-sin-mensaje')).toMatchObject({ estado: 'descartado', titulo: 'T2' });
    expect(await verConsola(dueno)).toHaveLength(2);
    expect((await tgCadena('WEB_CO')).consejos).toEqual([]);
    expect((await como(dueno, () => db.query(`select * from public.consola_consejos`))).rows).toEqual([]);
    await expect(como(dueno, () => db.query(`select public.consola_guardar('[]')`))).rejects.toThrow(/permission denied/);
    expect((await como(dueno, () => db.query(`select * from public.lucid_sin_cerrar`))).rows).toEqual([]);
    await expect(como(dueno, () => db.query(`select public.tg_cadena_internet('WEB_CO', '2026-09-30')`))).rejects.toThrow(/permission denied/);
    expect(await pantalla(otro)).toBeNull();
    await expect(como(otro, () => db.query(`select public.app_guardar_costo_producto('Vaso', 1)`))).rejects.toThrow(/Solo el dueño/);
    await como(dueno, () => db.query(`select public.app_guardar_costo_producto(' vaso ', 9000)`));
    expect((await db.query(`select costo::int c from public.app_costos_producto where producto = 'VASO'`)).rows).toEqual([{ c: 9000 }]);
    for (const f of [`ventas_internet('WEB_CO', '2026-09-01', '2026-09-30')`, `lucid_llave()`]) {
      await expect(como(dueno, () => db.query(`select public.${f}`))).rejects.toThrow(/permission denied/);
    }
    expect((await como(dueno, () => db.query(`select * from public.lucid_pedidos`))).rows).toEqual([]);
    expect(JSON.stringify((await db.query(`select public.pauta_para_conector('2020-01-01', '2030-01-01')`)).rows)).not.toMatch(/Ana P|300000000/);
  });
  it('califica cada anuncio con pedidos ya terminados y no opina cuando faltan datos', async () => {
    // Venta 100.000, costo 50.000, flete 10.000 (y 5.000 más si se devuelve). Todos los pedidos son del mismo día.
    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id, tz_offset_min) values ('NOTA_CO', 'Nota', 'tienda', 'CO', 'COP', 32, -300);
      insert into public.app_costos_producto (cuenta, producto, costo) values ('NOTA_CO', 'CAJA', 50000);
      insert into public.meta_cuentas_ads (id, nombre, red) values ('91', 'NotaMeta', 'meta'), ('92', 'NotaTik', 'tiktok');`);
    const casos: [string, number, number, number, number, string, string, string][] = [
      // id, gasto, entregados, devueltos, en camino, cuenta, nota, motivo
      ['900000001', 100000, 11, 1, 0, '91', 'subir', 'gana_bien'],
      ['900000002', 400000, 11, 1, 0, '92', 'dejar', 'gana_poco'],
      ['900000003', 500000, 11, 1, 0, '91', 'mejorar', 'pauta_cara'],
      ['900000004', 300000, 8, 4, 0, '91', 'mejorar', 'devoluciones'],
      ['900000005', 900000, 11, 1, 0, '91', 'apagar', 'pauta_cara'],
      ['900000006', 100000, 2, 10, 0, '91', 'apagar', 'pierde_antes'],
      ['900000007', 200000, 0, 0, 0, '91', 'apagar', 'sin_pedidos'],
      ['900000008', 10000, 0, 0, 0, '91', 'faltan_datos', 'pocos'],
      ['900000009', 10000, 9, 0, 0, '91', 'faltan_datos', 'pocos'],
      ['900000010', 10000, 12, 0, 8, '91', 'faltan_datos', 'en_camino'],
      ['900000011', 0, 12, 0, 0, '91', 'faltan_datos', 'sin_gasto'],
    ];
    let n = 0;
    for (const [ad, gasto, si, no, camino, cta] of casos) {
      if (gasto) await db.query(`insert into public.meta_anuncios_dia (cuenta_id, fecha, anuncio_id, anuncio, gasto_cop) values ($1, '2026-09-02', $2, 'Ad', $3)`, [cta, ad, gasto]);
      for (const [cuantos, est] of [[si, 4], [no, 5], [camino, 2]] as const) for (let i = 0; i < cuantos; i++) {
        const id = ++n, guia = `n${String(id).padStart(5, '0')}`;
        await db.query(`insert into public.effi_guias (cuenta, empresa, sucursal, id, guia, fecha_trans, est_guia_efficommerce, valor_recaudo, recaudo, vigente, contenido) values ('NOTA_CO', 1, 5, $1, $2, '2026-09-02 15:00Z', $3, 100000, true, true, '1 * Caja.')`, [id, guia, est]);
        await db.query(`insert into public.effi_wallet (cuenta, id, guia_inicial, t_movimiento, valor, vigente) values ('NOTA_CO', $1, $2, 7, -10000, true)`, [800000 + id, guia]);
        if (est === 5) await db.query(`insert into public.effi_wallet (cuenta, id, guia_inicial, t_movimiento, valor, vigente) values ('NOTA_CO', $1, $2, 9, -5000, true)`, [810000 + id, guia]);
        await db.query(`insert into public.lucid_pedidos (guia, contacto_id, anuncio_id) values ($1, '1', $2)`, [guia, ad]);
      }
    }
    await db.exec(`refresh materialized view public.effi_mv_guia_wallet`);
    const ver = async (llenando = false) => (await db.query<{ d: any }>(`select public.calificar_anuncios('NOTA_CO', '2026-09-01', '2026-09-30', $1) d`, [llenando])).rows[0]!.d;
    const v = await ver();
    const de = (id: string) => v.anuncios.find((a: any) => a.anuncio_id === id);
    for (const [ad, , , , , , nota, motivo] of casos) expect([ad, de(ad).nota, de(ad).motivo]).toEqual([ad, nota, motivo]);
    expect(de('900000001')).toMatchObject({ tope: Math.round((11 * 40000 - 15000) / 12), pauta_pedido: 8333, activo: false });
    expect(v.redes.map((r: any) => [r.red, r.conectada, r.pedidos])).toEqual([['meta', true, 101], ['tiktok', true, 12], ['google', false, 0]]);
    expect((await ver(true)).anuncios.every((a: any) => a.nota === 'faltan_datos')).toBe(true);
    await db.exec(`delete from public.app_costos_producto where cuenta = 'NOTA_CO'`);
    expect((await ver()).anuncios.find((a: any) => a.anuncio_id === '900000001').motivo).toBe('sin_costo');

    const otro = '00000000-0000-0000-0000-000000000002';
    expect((await como(otro, () => db.query<{ d: any }>(`select public.app_calificar_anuncios() d`))).rows[0]!.d).toBeNull();
    await expect(como(otro, () => db.query(`select public.calificacion_actual()`))).rejects.toThrow(/permission denied/);
    expect((await db.query<{ d: any }>(`select public.pauta_para_conector('2026-09-01', '2026-09-30') d`)).rows[0]!.d.calificacion).toHaveProperty('redes');
  });
  it('ganancia por pedido: Effi manda, el dinero se cuenta una vez y lo que no cuadra sale aparte', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001', otro = '00000000-0000-0000-0000-000000000002';
    await db.query("insert into auth.users (id, email) values ($1, 'dueno@example.com'), ($2, 'sin@example.com') on conflict (id) do nothing", [dueno, otro]);
    const lineas = async (c: string) => (await db.query<{ u: number; p: string }>(`select unidades::int u, producto p from public.guia_lineas($1)`, [c])).rows;
    expect(await lineas('2 * OLLA VAPOR 1.8L  GRIS. 1 * FLETE. .')).toEqual([{ u: 2, p: 'OLLA VAPOR 1.8L GRIS' }]);
    expect(await lineas('1 * VENTILADOR 16" 100. 3 * Vaso.')).toEqual([{ u: 1, p: 'VENTILADOR 16" 100' }, { u: 3, p: 'VASO' }]);

    // Seis pedidos: entregado, devuelto, entregado con reliquidación de flete, entregado sin dinero, devuelto sin nota y en camino.
    const guia = (id: number, est: number, valor: number, cont: string) => `('GAN_CO', 1, 5, ${id}, 'p000${id}', '2026-08-05 15:00Z', '2026-08-10 15:00Z', ${est}, ${valor}, true, true, '${cont}', 1, 5, ${100 + id}, 'Cliente ${id}')`;
    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id, tz_offset_min) values ('GAN_CO', 'Ganancia', 'tienda', 'CO', 'COP', 33, -300);
      insert into public.inv_articulos (cuenta, id, descripcion, compras, costo_ultimo) values ('GAN_CO', 1, 'Olla  Alta 1.8L', true, 50000), ('GAN_CO', 2, 'OLLA ALTA 1.8L', false, 90000);
      insert into public.effi_guias (cuenta, empresa, sucursal, id, guia, fecha_trans, fecha_estado_final, est_guia_efficommerce, valor_recaudo, recaudo, vigente, contenido, t_trans_ref, sucursal_ref, id_ref, nombre_destinatario) values
        ${[guia(1, 4, 290000, '2 * OLLA ALTA 1.8L. 1 * FLETE. .'), guia(2, 5, 145000, '1 * OLLA ALTA 1.8L. 1 * FLETE. .'), guia(3, 4, 145000, '1 * OLLA ALTA 1.8L. 1 * FLETE. .'),
          guia(4, 4, 145000, '1 * OLLA ALTA 1.8L. 1 * FLETE. .'), guia(5, 5, 145000, '1 * OLLA ALTA 1.8L. 1 * FLETE. .'), guia(6, 2, 145000, '1 * OLLA ALTA 1.8L. 1 * FLETE. .')].join(',')};
      insert into public.effi_wallet (cuenta, id, guia_inicial, t_movimiento, valor, vigente) values
        ('GAN_CO', 700001, 'p0001', 1, 290000, true), ('GAN_CO', 700002, 'p0001', 7, -28000, true), ('GAN_CO', 700003, 'p0001', 15, -1160, true), ('GAN_CO', 700004, 'p0002', 9, -18000, true),
        ('GAN_CO', 700005, 'p0003', 1, 145000, true), ('GAN_CO', 700006, 'p0003', 7, -20000, true), ('GAN_CO', 700007, 'p0003', 23, -3000, true), ('GAN_CO', 700008, 'p0005', 9, -18000, true);
      insert into public.meta_cuentas_ads (id, nombre) values ('93', 'GanAds');
      insert into public.meta_anuncios_dia (cuenta_id, fecha, anuncio_id, anuncio, gasto_cop) values ('93', '2026-08-04', '930000001', 'Olla video', 30000);
      insert into public.lucid_contactos (contacto_id, pedido_en) values ('93', '2026-08-05Z');`);
    await db.query(`select public.lucid_guardar_pedidos($1::jsonb)`, [JSON.stringify([{ contacto_id: '93', guia: 'p0001', anuncio_id: '930000001', lucid_sales_id: '7000001' },
      { contacto_id: '93', guia: 'p0002', anuncio_id: '930000001' }, { contacto_id: '93', guia: 'p9999', lucid_sales_id: '7000009' }])]);
    await db.exec(`update public.lucid_pedidos set visto_en = now() - interval '3 days' where guia = 'p9999'`);
    const ver = async (v = 'todos', b: string | null = null) => (await db.query<{ d: any }>(`select public.pedidos_ganancia('GAN_CO', '2026-08-01', '2026-08-31', $1, $2) d`, [v, b])).rows[0]!.d;
    const de = (d: any, g: string) => d.filas.find((x: any) => x.guia === g);
    // Sin la copia de los documentos no se acusa a nadie: solo se marca el dinero que falta.
    let d = await ver();
    expect(d.filas.filter((x: any) => x.avisos.length).map((x: any) => [x.guia, x.avisos])).toEqual([['p0004', ['sin_dinero']]]);

    const venta = (id: number, total: number, pdte: number) => ({ t: 1, sucursal: 5, id: 100 + id, numero: `F-${id}`, fecha: '2026-08-05T15:00:00Z', total, pdte, vigente: true });
    const nota = (tipo: string, id: number, ref: number, valor: number) => ({ tipo, sucursal: 5, id, numero: `${tipo}-${id}`, fecha: '2026-08-12T15:00:00Z', vigente: true, t_ref: 1, sucursal_ref: 5, id_ref: 100 + ref, valor });
    const guardar = () => db.query(`select public.documentos_guardar('GAN_CO', $1::jsonb, $2::jsonb)`, [
      JSON.stringify([venta(1, 290000, 0), venta(2, 145000, 0), venta(3, 145000, 145000), venta(4, 145000, 145000), venta(5, 145000, 145000)]),
      JSON.stringify([nota('nota_credito', 1, 2, 145000), nota('ingreso', 9, 1, 290000)])]);
    await guardar(); await guardar(); // repetir no duplica
    for (const r of ['factura_v', 'nota_credito_v']) await db.query(`select public.documentos_anotar('GAN_CO', $1, '2026-08-01', false, null)`, [r]);
    d = await ver();
    expect(de(d, 'p0001')).toMatchObject({ factura: 'F-1', ingreso: 'ingreso-9', nota: null, pagada: true, lucid_sales_id: '7000001', anuncio: 'Olla video', entro: 290000, flete: 28000, x4: 1160, otros: 0,
      costo: 119000, pauta: 15000, queda: 290000 - 28000 - 1160 - 119000 - 15000, avisos: [] }); // 50.000 + 19 %, dos unidades; el comprobante no suma
    expect(de(d, 'p0002')).toMatchObject({ nota: 'nota_credito-1', entro: 0, costo: 0, queda: -18000 - 15000, avisos: [] });
    expect(de(d, 'p0003')).toMatchObject({ otros: 3000, queda: 145000 - 23000 - 59500, avisos: ['sin_comprobante'] });
    expect(de(d, 'p0004')).toMatchObject({ queda: null, avisos: ['sin_dinero', 'sin_comprobante'] });
    expect(de(d, 'p0005').avisos).toEqual(['sin_nota']);
    expect(de(d, 'p0006')).toMatchObject({ queda: null, factura: null, avisos: ['sin_factura'] });
    expect(d.resumen).toMatchObject({ pedidos: 6, entregados: 3, devueltos: 2, en_camino: 1, no_cuadran: 4, contados: 4, entro: 435000, cobros: 88160, costo: 178500, costo_devueltos: 36000, pauta: 30000, por_entrar: 145000,
      queda: 435000 - 88160 - 178500 - 30000 });
    // Wallet sin pedido: sin guía cambia el total; con una guía que el panel no tiene, solo se muestra. De otro mes o un retiro, nada.
    expect(d.resumen).toMatchObject({ sin_pedido: 0, sueltos: [] });
    await db.exec(`insert into public.effi_wallet (cuenta, id, guia_inicial, t_movimiento, tipo_movimiento, valor, vigente, fecha_trans) values
      ('GAN_CO', 700010, null, 23, 'Reliquidación de flete', -9000, true, '2026-08-20 15:00Z'), ('GAN_CO', 700011, 'vieja1', 23, 'Reliquidación de flete', -5000, true, '2026-08-20 15:00Z'),
      ('GAN_CO', 700012, null, 4, 'Retención en la fuente a favor', 2000, true, '2026-09-01 04:00Z'), ('GAN_CO', 700013, null, 4, 'Retención en la fuente a favor', 700, true, '2026-09-01 06:00Z'),
      ('GAN_CO', 700014, null, 18, 'Retiro', -50000, true, '2026-08-20 15:00Z'), ('GAN_CO', 700015, null, 23, 'Reliquidación de flete', -800, false, '2026-08-20 15:00Z')`);
    const conSueltos = (await ver()).resumen;
    expect(conSueltos).toMatchObject({ sin_pedido: -7000, queda: d.resumen.queda - 7000 });
    expect(conSueltos.sueltos.map((x: any) => [x.tipo, Number(x.valor), x.cuenta_en_total])).toEqual([['Reliquidación de flete', -9000, true], ['Reliquidación de flete', -5000, false], ['Retención en la fuente a favor', 2000, true]]);
    expect(d.solo_lucid).toMatchObject({ total: 1, filas: [{ guia: 'p9999', lucid_sales_id: '7000009' }] });
    expect((await ver('no_cuadran')).total_filas).toBe(4);
    expect((await ver('todos', 'f-2')).filas.map((x: any) => x.guia)).toEqual(['p0002']);
    // El costo que escribe el dueño manda sobre el de Effi, y los anuncios usan el mismo.
    await db.exec(`insert into public.app_costos_producto (cuenta, producto, costo) values ('GAN_CO', 'OLLA ALTA 1.8L', 60000); refresh materialized view public.effi_mv_guia_wallet`);
    expect(de(await ver(), 'p0001').costo).toBe(120000);
    const v = (await db.query<{ d: any }>(`select public.ventas_internet('GAN_CO', '2026-08-01', '2026-08-31') d`)).rows[0]!.d;
    expect(v.anuncios[0]).toMatchObject({ falta_costo: false, queda: 290000 - 28000 - 1160 - 18000 - 120000 - 30000 });
    expect(v.productos).toHaveLength(1);

    await db.exec(`update public.effi_accounts set recibe_meta = (slug = 'GAN_CO') where pais = 'CO' and tipo = 'tienda'; update public.effi_guias set fecha_trans = now() where cuenta = 'GAN_CO'`);
    await db.query(`select public.ganancia_precalcular()`);
    await db.query(`select public.ganancia_precalcular()`);
    const lista = (u: string) => como(u, () => db.query<{ d: any }>(`select public.app_ganancia_lista() d`)).then((r) => r.rows[0]!.d);
    const l = await lista(dueno);
    expect(l.meses).toHaveLength(2);
    expect(l.fuentes.map((f: any) => f.fuente)).toEqual(['effi', 'documentos', 'lucid_bot', 'lucid_sales', 'pauta']);
    expect(await lista(otro)).toBeNull();
    // La ganancia real usa los dos últimos meses completos con 28 días de cerrados: los nuevos aún se pueden devolver.
    const real = async (dia: string) => (await db.query<{ d: any }>(`select public.ganancia_internet_real('GAN_CO', $1) d`, [dia])).rows[0]!.d;
    expect((({ desde, hasta }) => [desde, hasta])(await real('2026-12-29'))).toEqual(['2026-10-01', '2026-11-30']);
    expect((({ desde, hasta }) => [desde, hasta])(await real('2026-12-27'))).toEqual(['2026-09-01', '2026-10-31']);
    const web = (u: string) => como(u, () => db.query<{ d: any }>(`select public.app_ganancia_internet() d`)).then((r) => r.rows[0]!.d);
    expect(await web(dueno)).not.toHaveProperty('calculado_en'); // sin guardar todavía: se calcula en el momento
    await db.query(`select public.ganancia_guardar_internet()`); await db.query(`select public.ganancia_guardar_internet()`);
    expect(await web(dueno)).toMatchObject({ calculado_en: expect.any(String), productos: expect.any(Array) });
    expect(await web(otro)).toBeNull();
    const app = (u: string) => como(u, () => db.query<{ d: any }>(`select public.app_pedidos_ganancia('2020-01-01', '2030-01-01') d`)).then((r) => r.rows[0]!.d);
    expect((await app(dueno))).toMatchObject({ cuenta: 'GAN_CO', total_filas: 6 });
    expect(await app(otro)).toBeNull();
    // Informe de Telegram: las mismas cifras del panel, solo para la empresa que vende por internet y solo desde el servidor.
    const tg = async (f: string) => (await db.query<{ d: any }>(`select public.${f} d`)).rows[0]!.d;
    const hoy = (await db.query<{ h: string }>(`select (now() at time zone 'America/Bogota')::date::text h`)).rows[0]!.h;
    const delMes = (await db.query<{ d: any }>(`select public.pedidos_ganancia('GAN_CO', date_trunc('month', $1::date)::date, $1::date) d`, [hoy])).rows[0]!.d;
    const meta = (u: string) => como(u, () => db.query<{ d: any }>(`select public.app_internet_meta() d`)).then((r) => r.rows[0]!.d);
    const ponerMeta = (u: string, a: number, b: number) => como(u, () => db.query(`select public.app_guardar_internet_meta($1, $2)`, [a, b]));
    expect(await meta(dueno)).toMatchObject({ meta: null, entregados: 3 });
    await expect(ponerMeta(otro, 5000000, 100000)).rejects.toThrow(/Solo el dueño/);
    await expect(ponerMeta(dueno, 0, 100000)).rejects.toThrow(/en pesos/);
    await ponerMeta(dueno, 4000000, 100000); await ponerMeta(dueno, 5000000, 100000);
    // 580.000 entregados − fletes de ida y de devolución − 4x1000. El costo del producto no se resta aquí.
    expect(await meta(dueno)).toMatchObject({ meta: 5000000, meta_pauta: 100000, neto: 580000 - 28000 - 1160 - 18000 - 20000 - 18000, entregados: 3, en_camino: 1 });
    expect(await meta(otro)).toBeNull();
    const mesTg = await tg(`tg_ganancia_mes('GAN_CO', '${hoy}')`);
    expect(mesTg).toMatchObject({ ...delMes.resumen, mes: hoy.slice(0, 7), meta: { meta: 5000000 }, estados: { ENTREGADO: 3, DEVOLUCION: 2 } });
    expect(mesTg.avisos).toMatchObject({ sin_nota: 1, sin_dinero: 1 });
    expect(await tg(`tg_internet_dia('GAN_CO', '${hoy}')`)).toMatchObject({ despachados: 6, valor: 1015000, wallet: { movimientos: 0 } });
    expect(await tg(`tg_internet_dia('GAN_CO', '2026-08-20')`)).toMatchObject({ despachados: 0, wallet: { movimientos: 3, entro: 0, cobros: 14000, traslados: -50000 } });
    expect((await tg(`tg_ventas_internet('GAN_CO', '${hoy}')`)).productos).toHaveLength(1);
    const ventasTg = await tg(`tg_ventas_internet('GAN_CO', '${hoy}')`);
    expect(Object.keys(ventasTg).sort()).toEqual(['devoluciones', 'meta_devoluciones', 'productos', 'real', 'resumen']); // nada se pierde al redefinirla
    expect(ventasTg.meta_devoluciones).toMatchObject({ meta: 20 });
    expect(ventasTg.meta_devoluciones).not.toHaveProperty('rescate');
    expect(await tg(`tg_anuncios('GAN_CO')`)).toHaveProperty('anuncios');
    for (const f of [`tg_internet_dia('WEB_CO', '${hoy}')`, `tg_ganancia_mes('WEB_CO', '${hoy}')`, `tg_ventas_internet('WEB_CO', '${hoy}')`, `tg_anuncios('WEB_CO')`]) expect(await tg(f)).toBeNull();
    for (const f of [`tg_internet_dia('GAN_CO', '${hoy}')`, `tg_ganancia_mes('GAN_CO', '${hoy}')`, `tg_ventas_internet('GAN_CO', '${hoy}')`, `tg_anuncios('GAN_CO')`]) {
      await expect(como(dueno, () => db.query(`select public.${f}`))).rejects.toThrow(/permission denied/);
    }
    expect((await db.query<{ d: any }>(`select public.documentos_por_leer() d`)).rows[0]!.d).toMatchObject({ cuenta: 'GAN_CO', sucursales: [5], listos: { factura_v: '2026-08-01' } });
    for (const f of [`pedidos_ganancia('GAN_CO', '2026-08-01', '2026-08-31')`, `documentos_por_leer()`, `ganancia_precalcular()`]) {
      await expect(como(dueno, () => db.query(`select public.${f}`))).rejects.toThrow(/permission denied/);
    }
    expect((await como(dueno, () => db.query(`select * from public.effi_ventas_doc`))).rows).toEqual([]);
  });
  it('inventario: agotados, reposición y categorías solo para quien tiene el módulo; las ventas las escribe el servidor', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    await db.query("insert into auth.users (id, email) values ($1, 'dueno@example.com'), ($2, 'sin@example.com') on conflict (id) do nothing", [dueno, otro]);
    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('INV_GT', 'Inventario de prueba', 'tienda', 'GT', 'GTQ', 10) on conflict (slug) do nothing`);
    const filas = JSON.stringify([
      { id: 1, descripcion: 'Vaso azul', nombre_categoria: 'Cocina', compras: true, gestion_stock: 3, stock_empresa: 0, stock_minimo: 2, costo_promedio: 10,
        stock_bodegas: [{ bodega: 1, nombre_bodega: 'Principal', stock: 0 }] },
      { id: 2, descripcion: 'Plato rojo', nombre_categoria: 'Cocina', compras: true, gestion_stock: 3, stock_empresa: 50, stock_minimo: 0, costo_promedio: 5, stock_bodegas: [] },
      { id: 3, descripcion: 'Servicio', compras: true, gestion_stock: 0, stock_bodegas: [] },
    ]);
    await db.query(`select public.inv_guardar_articulos('INV_GT', $1::jsonb, 1, 1, true)`, [filas]);
    await db.query(`select public.inv_guardar_ventas('INV_GT', 30, $1::jsonb)`, [JSON.stringify([{ articulo: 1, unidades: 30, total: 600 }])]);
    await db.query(`select public.inv_guardar_ventas('INV_GT', 90, $1::jsonb)`, [JSON.stringify([{ articulo: 1, unidades: 80, total: 1600 }])]);
    await expect(como(dueno, () => db.query(`select public.inv_guardar_ventas('INV_GT', 30, '[]'::jsonb)`))).rejects.toThrow(/permission denied/);
    const tablero = (quien: string) => como(quien, () => db.query<{ t: any }>(`select public.inv_tablero('INV_GT', 30) t`));
    expect((await tablero(otro)).rows[0]!.t).toBeNull();
    const t = (await tablero(dueno)).rows[0]!.t;
    expect(t.resumen.articulos).toBe(2);
    expect(t.agotados.map((a: { id: number }) => a.id)).toEqual([1]);
    expect(t.por_bodega).toEqual([{ bodega: 'Principal', agotados: 1 }]);
    expect(t.reposicion).toHaveLength(1);
    expect(Number(t.reposicion[0].sugerido)).toBe(30);
    expect(t.quietos.map((a: { id: number }) => a.id)).toEqual([2]);
    expect(t.categorias[0].categoria).toBe('Cocina');
  });
  it('todo costo de Effi lleva el IVA propio del artículo, en todas las cuentas; un costo en $0 no cuenta', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const f = async (...x: (number | string | null)[]) => { const r = (await db.query<{ c: string | null }>(`select public.costo_con_iva($1, $2, $3, $4, $5) c`, x)).rows[0]!.c; return r == null ? null : Number(r); };
    expect(await f(0, 0, 24285.71, 19, 'CO')).toBeCloseTo(28899.9949, 4);
    expect([await f(100, 90, 80, 5, 'CO'), await f(0, 90, 80, 0, 'CO'), await f(100, null, null, null, 'CO'), await f(100, null, null, null, 'GT'), await f(0, null, 0, 19, 'CO')]).toEqual([105, 90, 119, 100, null]);
    await db.query("insert into auth.users (id, email) values ($1, 'dueno@example.com') on conflict (id) do nothing", [dueno]);
    for (const cuenta of ['IVA_UNO_CO', 'IVA_DOS_CO']) {
      await db.query(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ($1, 'IVA de prueba', 'tienda', 'CO', 'COP', $2)`, [cuenta, cuenta === 'IVA_UNO_CO' ? 41 : 42]);
      await db.query(`select public.inv_guardar_articulos($1, $2::jsonb, 1, 1, true)`, [cuenta, JSON.stringify([
        { id: 1, descripcion: 'Con cinco', gestion_stock: 1, stock_empresa: 10, stock_minimo: 12, costo_promedio: 100, costo_ultimo: 200, iva: 5 },
        { id: 2, descripcion: 'Solo manual', gestion_stock: 1, stock_empresa: 10, costo_promedio: 0, costo_ultimo: 0, costo_manual: 100, iva: 19 },
        { id: 3, descripcion: 'Sin costo', gestion_stock: 1, stock_empresa: 10, costo_promedio: 0, costo_ultimo: 0, costo_manual: 0, iva: 19 }])]);
      const t = (await como(dueno, () => db.query<{ t: any }>(`select public.inv_tablero($1, 30) t`, [cuenta]))).rows[0]!.t;
      expect(Number(t.resumen.valor_stock)).toBe(1050 + 1190);
      expect(t.reposicion.map((x: any) => Number(x.costo))).toEqual([210]);
      expect((await db.query<{ p: string; c: number }>(`select producto p, costo::int c from public.costos_internet($1) order by 1`, [cuenta])).rows).toEqual([{ p: 'CON CINCO', c: 210 }, { p: 'SOLO MANUAL', c: 119 }]);
    }
  });
  it('historia desde octubre: pide solo lo que falta antes de la carga inicial y no se repite', async () => {
    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id, activa) values ('HIS_CO', 'Historia', 'tienda', 'CO', 'COP', 51, true), ('HIS_VIEJA_CO', 'Con todo', 'tienda', 'CO', 'COP', 52, true);
      insert into public.effi_sync_jobs (cuenta, recurso, desde_utc, hasta_utc, avance_utc, estado) select c, r, d::timestamptz, '2026-12-17Z', '2026-12-17Z', 'listo'
        from (values ('HIS_CO', '2026-10-18Z'), ('HIS_VIEJA_CO', '2026-01-01Z')) x(c, d), unnest(array['guias', 'wallet', 'hist']) r`);
    const sql = readFileSync(new URL('../migrations/20261229030000_historia_desde_octubre.sql', import.meta.url), 'utf8');
    await db.exec(sql); await db.exec(sql);
    expect((await db.query(`select cuenta, recurso, hasta_utc = '2026-10-18Z' as hasta from public.effi_sync_jobs where cuenta like 'HIS%' and estado = 'pendiente' order by id`)).rows)
      .toEqual(['guias', 'wallet', 'hist'].map((recurso) => ({ cuenta: 'HIS_CO', recurso, hasta: true })));
  });
  it('el combo toma el costo del artículo de compra con el mismo nombre y referencia, nunca el de otra', async () => {
    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('COMBO_CO', 'Combos', 'tienda', 'CO', 'COP', 61);
      insert into public.inv_articulos (cuenta, id, descripcion, compras, costo_ultimo, costo_manual, iva) values
        ('COMBO_CO', 1, 'JARRA AZUL 2EN1 RF100', true, 100, 0, 19), ('COMBO_CO', 2, 'JARRA AZUL 2EN1 RF 100', false, 0, 7, 19),
        ('COMBO_CO', 3, 'JARRA ROJA 2EN1 RF 101', false, 0, 7, 19),
        ('COMBO_CO', 4, 'PLATO-HONDO', true, 10, 0, 5), ('COMBO_CO', 5, 'PLATO/HONDO', true, 20, 0, 5), ('COMBO_CO', 6, 'PLATO HONDO', false, 0, 0, 5)`);
    expect((await db.query(`select producto p, costo::int c from public.costos_internet('COMBO_CO') order by costo, replace(producto, ' ', '') desc, length(producto) desc`)).rows)
      .toEqual([{ p: 'PLATO-HONDO', c: 11 }, { p: 'PLATO/HONDO', c: 21 }, { p: 'JARRA AZUL 2EN1 RF 100', c: 119 }, { p: 'JARRA AZUL 2EN1 RF100', c: 119 }]);
  });
  it('el combo con otro nombre toma el costo por código de barras, solo si sus palabras están en el artículo de compra', async () => {
    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('CODIGO_CO', 'Códigos', 'tienda', 'CO', 'COP', 62);
      insert into public.inv_articulos (cuenta, id, descripcion, compras, costo_ultimo, iva, codigos) values
        ('CODIGO_CO', 1, 'JARRA MARCA AZUL + TAPA RF 500', true, 100, 19, '{70000001}'), ('CODIGO_CO', 2, 'JARRA AZUL MARCA + TAPA RF 500', false, 0, 19, '{70000001}'),
        ('CODIGO_CO', 3, 'PLANCHA MARCA 2 PUESTOS 601/602', true, 200, 19, '{70000002,70000003}'), ('CODIGO_CO', 4, 'PLANCHA MARCA GRANDE', true, 300, 19, '{70000003}'),
        ('CODIGO_CO', 5, 'PLANCHA MARCA 601/602', false, 0, 19, '{70000002,70000003}'),
        ('CODIGO_CO', 6, 'JARRA AZUL MARCA X2', false, 0, 19, '{70000001}'), ('CODIGO_CO', 7, 'JARRA AZUL SIN CODIGO', false, 0, 19, '{}'),
        ('CODIGO_CO', 8, 'PLANCHA MARCA', false, 0, 19, '{70000003}')`);
    expect((await db.query(`select c.producto p, c.costo::int c from public.costos_internet('CODIGO_CO') c join public.inv_articulos a on a.cuenta = 'CODIGO_CO' and a.descripcion = c.producto and not a.compras order by 2`)).rows)
      .toEqual([{ p: 'JARRA AZUL MARCA + TAPA RF 500', c: 119 }, { p: 'PLANCHA MARCA 601/602', c: 238 }]);
  });
  it('el repaso vuelve a leer las guías con un solo trabajo por cuenta, sin pisar el que está andando', async () => {
    const rep = async () => (await db.query<any>(`select id::int, estado, desde_utc, avance_utc, filas::int from public.effi_sync_jobs where repaso and cuenta = 'REP_CO' and recurso = 'guias'`)).rows;
    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('REP_CO', 'Repaso', 'tienda', 'CO', 'COP', 71)`);
    await db.query(`select public.effi_sync_repasar('guias', now() - interval '75 days')`);
    const [a] = await rep();
    await db.exec(`update public.effi_sync_jobs set avance_utc = now() - interval '5 days', filas = 8 where id = ${a.id}`);
    await db.query(`select public.effi_sync_repasar('guias', now() - interval '75 days')`);
    expect((await rep())[0]).toMatchObject({ id: a.id, filas: 8, estado: 'pendiente' });
    await db.exec(`update public.effi_sync_jobs set estado = 'listo', terminado_en = now() where id = ${a.id}`);
    await db.query(`select public.effi_sync_repasar('guias', now() - interval '75 days')`);
    const filas = await rep();
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ id: a.id, filas: 0, estado: 'pendiente' });
    expect(filas[0].avance_utc).toEqual(filas[0].desde_utc);
    // Otra carga normal de la misma cuenta no choca con el repaso.
    await db.query(`select public.effi_sync_encolar('guias', now() - interval '1 day')`);
    expect((await db.query(`select jobname from cron.job where jobname like 'effi-repaso%' order by 1`)).rows).toHaveLength(2);
    await db.exec(`update public.effi_accounts set activa = false where slug = 'REP_CO'`);
  });
  it('meta de devoluciones: por mes y producto, causas y pedidos por rescatar', async () => {
    for (const [d, t] of [['Calle 1 # 2-3 barrio Centro', 'domicilio'], ['Cra15 #4', 'domicilio'], ['Reclama en oficina Interrapidisimo', 'oficina'], ['oficina principal', 'oficina'], ['La casa azul', 'incompleta'], ['', 'incompleta']]) {
      expect((await db.query<{ t: string }>(`select public.tipo_entrega($1) t`, [d])).rows[0]!.t, d).toBe(t);
    }
    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id, tz_offset_min) values ('DEV_CO', 'Devueltas', 'tienda', 'CO', 'COP', 72, -300);
      insert into public.effi_guias (cuenta, empresa, sucursal, id, guia, fecha_trans, fecha_estado_final, est_guia_efficommerce, estado, valor_recaudo, recaudo, vigente, contenido, direccion_destinatario, nombre_ciudad_destinatario, telefonos_destinatario, nombre_destinatario, nombre_transportadora) values
        ${[[1, '2026-10-05', 4, 'Calle 1 # 2', 'Cali', '3000000001'], [2, '2026-10-06', 5, 'oficina', 'Lejos', '3000000002'], [3, '2026-10-07', 5, 'oficina', 'Lejos', '3000000003'], [4, '2026-10-08', 5, 'La casa', 'Lejos', '3000000004'],
          [5, '2026-11-20', 9, 'oficina', 'Cali', '3000000005'], [6, '2026-11-21', 2, 'Calle 3 # 4', 'Cali', '57 300 000 0002'], [7, '2026-11-22', 2, 'Calle 3 # 4', 'Cali', '3000000007'], [8, '2026-11-23', 2, 'Calle 3 # 4', 'Lejos', '3000000008'],
          [9, '2026-11-24', 3, 'Calle 3 # 4', 'Cali', '3000000009'], [10, '2026-11-24', 1, 'Calle 3 # 4', 'Cali', '3000000010', 'MENSAJERIA PROPIA'], [11, '2026-06-01', 5, 'Calle 3 # 4', 'Cali', '3000000011']]
          .map(([id, f, est, dir, ciu, tel, tr]) => `('DEV_CO', 72, 5, ${id}, 'd${id}', '${f} 15:00Z', ${[4, 5].includes(est as number) ? `'2026-10-20 15:00Z'` : 'null'}, ${est}, 'x', 100, true, true, '1 * OLLA. 1 * FLETE. .', '${dir}', '${ciu}', '${tel}', 'Cliente ${id}', '${tr ?? 'RAPIDA'}')`).join(',')};
      insert into public.effi_guia_estados (cuenta, empresa, sucursal, id_guia, fecha_hist_est, guia_inicial_adicional, est_guia_new, est_guia_new_efficommerce) values ('DEV_CO', 72, 5, 5, now() - interval '12 days 1 hour', false, 9, 9)`);
    const ver = async (clientes: boolean) => (await db.query<{ d: any }>(`select public.devoluciones_internet('DEV_CO', '2026-11-30', $1) d`, [clientes])).rows[0]!.d;
    const d = await ver(true);
    expect(d.meses).toEqual([{ mes: '2026-10', entregados: 1, devueltos: 3, abiertos: 0 }, { mes: '2026-11', entregados: 0, devueltos: 0, abiertos: 5 }]); // sin mensajería propia ni junio
    expect(d.productos).toEqual([{ producto: 'OLLA', meses: d.meses }]);
    expect(d.causas.find((c: any) => c.causa === 'oficina')).toEqual({ causa: 'oficina', entregados: 0, devueltos: 2, abiertos: 1 });
    expect(d.causas.find((c: any) => c.causa === 'ya_devolvio')).toEqual({ causa: 'ya_devolvio', entregados: 0, devueltos: 0, abiertos: 1 });
    expect(d.ciudades).toEqual([{ ciudad: 'Lejos', entregados: 0, devueltos: 3 }]);
    expect(d.rescate.map((r: any) => [r.guia, r.paso, r.ya_devolvio, r.ciudad_mala])).toEqual([['d5', 'oficina', false, false], ['d9', 'novedad', false, false], ['d6', 'riesgo', true, false], ['d8', 'riesgo', false, true]]);
    expect(d.rescate[0].dias).toBe(12);
    expect(d.por_rescatar).toEqual({ oficina: 1, novedad: 1, riesgo: 2, valor: 200 });
    expect(JSON.stringify(await ver(false))).not.toMatch(/Cliente|300000/);
    const [dueno, otro] = ['00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000002'];
    const app = (u: string) => como(u, () => db.query<{ d: any }>(`select public.app_devoluciones_internet() d`)).then((r) => r.rows[0]!.d);
    expect(await app(dueno)).toMatchObject({ meta: 20 });
    expect(await app(otro)).toBeNull();
    await expect(como(dueno, () => db.query(`select public.devoluciones_internet('DEV_CO', '2026-11-30', true)`))).rejects.toThrow(/permission denied/);
    await db.exec(`update public.effi_accounts set activa = false where slug = 'DEV_CO'`);
  });
  it('los informes de varios meses tienen más tiempo que las demás consultas', async () => {
    expect((await db.query(`select proname n from pg_proc where 'statement_timeout=45s' = any (proconfig) order by 1`)).rows.map((r: any) => r.n))
      .toEqual(['app_ganancia_articulos', 'app_ganancia_internet', 'app_pedidos_ganancia', 'app_ventas_internet', 'ganancia_para_conector', 'pauta_para_conector']);
    // Sin esto, la base repite listas enteras por cada pedido cuando calcula mal cuántos vienen.
    expect((await db.query(`select proname n from pg_proc where 'enable_nestloop=off' = any (proconfig) order by 1`)).rows.map((r: any) => r.n))
      .toEqual(['costos_internet', 'pedidos_ganancia', 'ventas_internet']);
  });
  it('el artículo original guardado manda sobre el nombre parecido; sin su costo no se inventa', async () => {
    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('ORIG_CO', 'Originales', 'tienda', 'CO', 'COP', 63);
      insert into public.inv_articulos (cuenta, id, descripcion, compras, costo_ultimo, iva) values
        ('ORIG_CO', 1, 'VASO RF1', true, 100, 19), ('ORIG_CO', 2, 'TAZA', true, 200, 5), ('ORIG_CO', 3, 'NADA', true, 0, 19),
        ('ORIG_CO', 4, 'VASO RF 1', false, 0, 19), ('ORIG_CO', 5, 'JUEGO', false, 0, 19), ('ORIG_CO', 6, 'JUEGO SIN COSTO', false, 0, 19)`);
    const costos = async () => Object.fromEntries((await db.query<{ p: string; c: number }>(`select producto p, costo::int c from public.costos_internet('ORIG_CO')`)).rows.map((r) => [r.p, r.c]));
    expect(await costos()).toEqual({ 'VASO RF1': 119, TAZA: 210, 'VASO RF 1': 119 });
    await db.exec('begin');
    try {
      await db.exec(`create or replace function public.app_tienda_internet() returns text language sql stable as $$ select 'ORIG_CO' $$`);
      const guardar = (c: unknown) => db.query(`select public.combos_guardar($1)`, [JSON.stringify(c)]);
      await guardar([{ combo: 4, articulos: [{ articulo: 2, cantidad: 1 }] }, { combo: 5, articulos: [{ articulo: 1, cantidad: 2 }, { articulo: 2, cantidad: 1 }] },
        { combo: 6, articulos: [{ articulo: 1, cantidad: 1 }, { articulo: 3, cantidad: 1 }] }]);
      expect(await costos()).toEqual({ 'VASO RF1': 119, TAZA: 210, 'VASO RF 1': 210, JUEGO: 448 });
      await guardar([{ combo: 4, articulos: [{ articulo: 1, cantidad: 1 }] }]); // corrige uno y deja los demás
      const { rows: [{ v }] } = await db.query<{ v: any[] }>(`select public.combos_ver() v`);
      expect(v.map((c) => [c.combo, c.costo_con_iva, c.articulos.length])).toEqual([[6, null, 2], [5, 448, 2], [4, 119, 1]]);
      await expect(guardar([{ combo: 4, articulos: [{ articulo: 99, cantidad: 1 }] }])).rejects.toThrow('no está en el panel');
    } finally { await db.exec('rollback'); }
  });
  it('sucursales por usuario: el empleado solo ve el stock de sus sucursales; solo el dueño las asigna', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const emp = '00000000-0000-0000-0000-0000000000e5';
    await db.query("insert into auth.users (id, email) values ($1, 'dueno@example.com'), ($2, 'suc@example.com') on conflict (id) do nothing", [dueno, emp]);
    await db.exec(`
      insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('SUC_GT', 'Sucursales de prueba', 'tienda', 'GT', 'GTQ', 11) on conflict (slug) do nothing;
      update public.app_usuarios set rol = 'empleado', activo = true where user_id = '${emp}';
      insert into public.app_permisos (user_id, cuenta, modulos) values ('${emp}', 'SUC_GT', array['inventario']) on conflict do nothing;
    `);
    const filas = JSON.stringify([
      { id: 1, descripcion: 'Cuaderno', compras: true, gestion_stock: 3, stock_empresa: 10, foto: 'https://example.com/1.jpg',
        stock_bodegas: [{ sucursal: 1, bodega: 1, nombre_bodega: 'Norte', stock: 0 }, { sucursal: 2, bodega: 2, nombre_bodega: 'Sur', stock: 10 }] },
    ]);
    await db.query(`select public.inv_guardar_articulos('SUC_GT', $1::jsonb, 1, 1, true)`, [filas]);
    await db.query(`select public.inv_guardar_ventas('SUC_GT', 90, $1::jsonb)`, [JSON.stringify([{ articulo: 1, unidades: 5, total: 50 }])]);
    const tablero = (quien: string) => como(quien, () => db.query<{ t: any }>(`select public.inv_tablero('SUC_GT', 30) t`)).then((r) => r.rows[0]!.t);
    // Sin sucursales marcadas ve todas.
    expect((await tablero(emp)).resumen.agotados).toBe(0);
    await expect(como(emp, () => db.query(`select public.app_admin_sucursales($1, 'SUC_GT', array[1])`, [emp]))).rejects.toThrow(/Solo el dueño/);
    await como(dueno, () => db.query(`select public.app_admin_sucursales($1, 'SUC_GT', array[1, 1])`, [emp]));
    const t = await tablero(emp);
    expect(t.sucursales).toEqual([1]);
    expect(t.resumen.agotados).toBe(1);
    expect(t.agotados[0].bodegas.map((b: { nombre_bodega: string }) => b.nombre_bodega)).toEqual(['Norte']);
    expect(t.agotados[0].foto).toBe('https://example.com/1.jpg');
    expect(t.por_bodega).toEqual([{ bodega: 'Norte', agotados: 1 }]);
    // El dueño sigue viendo todo; la lista de usuarios trae las sucursales.
    expect((await tablero(dueno)).sucursales).toBeNull();
    const lista = (await como(dueno, () => db.query<{ l: any }>(`select public.app_admin_lista() l`))).rows[0]!.l;
    const p = lista.usuarios.find((u: { user_id: string }) => u.user_id === emp).permisos.find((x: { cuenta: string }) => x.cuenta === 'SUC_GT');
    expect(p.sucursales).toEqual([1]);
    // Una copia nueva sin foto no borra la que ya estaba.
    await db.query(`select public.inv_guardar_articulos('SUC_GT', $1::jsonb, 1, 1, true)`, [JSON.stringify([{ id: 1, descripcion: 'Cuaderno', stock_bodegas: [] }])]);
    expect((await db.query<{ foto: string }>(`select foto from public.inv_articulos where cuenta = 'SUC_GT' and id = 1`)).rows[0]!.foto).toBe('https://example.com/1.jpg');
  });
  it('asistente: lo ve quien tiene el módulo; solo el dueño o un socio pone la meta del mes', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const emp = '00000000-0000-0000-0000-0000000000a5';
    const otro = '00000000-0000-0000-0000-0000000000a6';
    await db.query("insert into auth.users (id, email) values ($1, 'dueno@example.com'), ($2, 'asis@example.com'), ($3, 'otro@example.com') on conflict (id) do nothing", [dueno, emp, otro]);
    await db.exec(`
      insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('ASIS_CO', 'Asistente de prueba', 'tienda', 'CO', 'COP', 12) on conflict (slug) do nothing;
      update public.app_usuarios set rol = 'empleado', activo = true where user_id in ('${emp}', '${otro}');
      insert into public.app_permisos (user_id, cuenta, modulos) values ('${emp}', 'ASIS_CO', array['asistente']), ('${otro}', 'ASIS_CO', array['inventario']) on conflict do nothing;
      insert into public.asis_indicadores (cuenta, bloque, desde, hasta, datos) values ('ASIS_CO', 'ventas', '2026-12-01', '2026-12-18',
        '{"kpis":{"ventas":100},"sucursal":{"ids":[1,2],"categorias":["Norte","Sur"],"valores":[70,30]}}');
      insert into public.inv_articulos (cuenta, id, descripcion, categoria, nombre_categoria, marca, nombre_marca, iva) values
        ('ASIS_CO', 1, 'Bola', 17, 'NAVIDAD', 5, 'ACME', 19), ('ASIS_CO', 2, 'Olla', 1, 'HOGAR', 5, 'ACME', 5);
    `);
    const resumen = (quien: string) => como(quien, () => db.query<{ r: any }>(`select public.asis_resumen('ASIS_CO') r`)).then((r) => r.rows[0]!.r);
    expect(await resumen(otro)).toBeNull();
    const r = await resumen(emp);
    expect(r.bloques.ventas.kpis.ventas).toBe(100);
    expect(r.metas).toEqual([]);
    expect(r.opciones).toBeNull();
    expect(r.puede_meta).toBe(false);
    const cuentas = (await como(emp, () => db.query<{ c: any }>(`select public.asis_cuentas() c`))).rows[0]!.c;
    expect(cuentas.map((c: { cuenta: string }) => c.cuenta)).toEqual(['ASIS_CO']);
    await expect(como(emp, () => db.query(`select public.asis_guardar_meta('ASIS_CO', 500)`))).rejects.toThrow(/Solo el dueño/);
    await expect(como(dueno, () => db.query(`select public.asis_guardar_meta('ASIS_CO', 0)`))).rejects.toThrow(/mayor que cero/);
    await como(dueno, () => db.query(`select public.asis_guardar_meta('ASIS_CO', 500.4)`));
    await como(dueno, () => db.query(`select public.asis_guardar_meta('ASIS_CO', 800)`));
    expect((await resumen(emp)).metas.map((m: { meta: string; vendido: string }) => [Number(m.meta), Number(m.vendido)])).toEqual([[800, 100]]);
    // Metas por sucursal (con IVA, del indicador) y por categoría en una sucursal (de las ventas por artículo, también con IVA).
    const hoy = (await db.query<{ d: string }>(`select to_char((now() + interval '-300 minutes')::date, 'YYYY-MM-DD') d`)).rows[0]!.d;
    await db.query(`select public.asis_guardar_dia('ASIS_CO', $1::date, $2::jsonb, $3::jsonb)`, [hoy, JSON.stringify([
      { sucursal: 1, articulo: 1, unidades: 2, total: 20 }, { sucursal: 1, articulo: 1, unidades: 1, total: 5 },
      { sucursal: 2, articulo: 1, unidades: 1, total: 7 }, { sucursal: 1, articulo: 2, unidades: 1, total: 9 },
      // La 1 cobra 19 % en la bola y 5 % en la olla; la 2 factura sin impuestos (página web): su precio ya es el del cliente.
    ]), JSON.stringify([{ sucursal: 1, impuestos: 5 }, { sucursal: 1, impuestos: 0.2 }, { sucursal: 2, impuestos: 0 }])]);
    await como(dueno, () => db.query(`select public.asis_guardar_meta('ASIS_CO', 50, 2)`));
    await como(dueno, () => db.query(`select public.asis_guardar_meta('ASIS_CO', 40, 1, 17)`));
    await como(dueno, () => db.query(`select public.asis_guardar_meta('ASIS_CO', 100, null, null, 5)`));
    const rd = await resumen(dueno);
    expect(rd.puede_meta).toBe(true);
    expect(rd.dias_contados).toBe(1);
    expect(rd.opciones.categorias.map((c: { nombre: string }) => c.nombre)).toEqual(['HOGAR', 'NAVIDAD']);
    const ver = (x: any) => x.metas.map((m: any) => [m.nombre_sucursal ?? '', m.nombre_categoria ?? '', m.nombre_marca ?? '', Number(m.vendido), m.con_iva]);
    // Primero la de toda la empresa; luego las más atrasadas (menor avance).
    expect(ver(rd)).toEqual([
      ['', '', '', 100, true], ['', '', 'ACME', 46.2, true], ['Sur', '', '', 30, true], ['Norte', 'NAVIDAD', '', 29.75, true],
    ]);
    // Un empleado con sucursal asignada solo ve las metas de su sucursal.
    await db.exec(`update public.app_permisos set sucursales = array[2] where user_id = '${emp}' and cuenta = 'ASIS_CO'`);
    const re = await resumen(emp);
    expect(re.limitado).toBe(true);
    expect(ver(re)).toEqual([['Sur', '', '', 30, true]]);
    const id = rd.metas.find((m: any) => m.nombre_sucursal === 'Sur').id;
    await expect(como(emp, () => db.query(`select public.asis_borrar_meta($1)`, [id]))).rejects.toThrow(/Solo el dueño/);
    await como(dueno, () => db.query(`select public.asis_borrar_meta($1)`, [id]));
    expect((await resumen(emp)).metas).toEqual([]);
  });
  it('ganancia por artículo: precio con IVA menos costo con IVA, sin contar lo que no tiene costo', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001', emp = '00000000-0000-0000-0000-0000000000a7';
    await db.query("insert into auth.users (id, email) values ($1, 'dueno@example.com'), ($2, 'ganancia@example.com') on conflict (id) do nothing", [dueno, emp]);
    await db.exec(`
      insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('GART_CO', 'Ganancia de prueba', 'tienda', 'CO', 'COP', 31) on conflict (slug) do nothing;
      update public.app_usuarios set rol = 'empleado', activo = true where user_id = '${emp}';
      insert into public.app_permisos (user_id, cuenta, modulos) values ('${emp}', 'GART_CO', array['inventario', 'asistente']) on conflict do nothing;
      insert into public.asis_indicadores (cuenta, bloque, desde, hasta, datos) values ('GART_CO', 'ventas', '2026-12-01', '2026-12-18',
        '{"kpis":{"devoluciones":500},"sucursal":{"ids":[1,5],"categorias":["Principal","PAGINA INTERNET"],"valores":[70,30]}}');
      insert into public.inv_articulos (cuenta, id, descripcion, costo_ultimo, costo_manual, iva) values
        ('GART_CO', 1, 'Vaso', 24285.71, 1, 19), ('GART_CO', 2, 'Libro', 0, 10000, 5), ('GART_CO', 3, 'GENERICO', 0, 0, 19), ('GART_CO', 4, 'Caja', 100000, null, 19);
    `);
    const dia = (d: string, f: [number, number, number, number][], imp: number) => db.query(`select public.asis_guardar_dia('GART_CO', $1::date, $2::jsonb, $3::jsonb)`,
      [d, JSON.stringify(f.map(([sucursal, articulo, unidades, total]) => ({ sucursal, articulo, unidades, total }))), JSON.stringify([{ sucursal: 1, impuestos: imp }, { sucursal: 5, impuestos: 0 }])]);
    // 65.500 con IVA = 55.042,02 sin IVA, la ficha con la que se confirmó la regla. El libro se vende a 9.450 y cuesta 10.500.
    const neto: [number, number, number, number][] = [[1, 1, 2, 110084.04], [1, 2, 1, 9000], [1, 3, 5, 1000], [1, 4, 1, 1000], [5, 1, 1, 92000]];
    await dia('2026-12-02', neto, 110084.04 * 0.19 + 9000 * 0.05 + 2000 * 0.19);
    await dia('2026-11-30', [[1, 1, 1, 55042.02]], 55042.02 * 0.19);
    const ver = async (quien: string, mes = '2026-12-01') => (await como(quien, () => db.query<{ r: any }>(`select public.app_ganancia_articulos('GART_CO', $1) r`, [mes]))).rows[0]!.r;
    expect(await ver(emp)).toBeNull();
    const r = await ver(dueno);
    expect([r.dias, r.devoluciones]).toEqual([1, 500]);
    expect(r.conteos).toEqual({ gana: 1, pierde: 1, sin_costo: 1, dudoso: 1 });
    expect(r.sucursales).toEqual([
      { sucursal: 1, nombre: 'Principal', internet: false, venta: 142830, venta_con_costo: 140450, costo: 68300, ganancia: 72150, venta_sin_costo: 1190, venta_dudosa: 1190, perdida: 1050 },
      { sucursal: 5, nombre: 'PAGINA INTERNET', internet: true, venta: 92000, venta_con_costo: 0, costo: null, ganancia: null, venta_sin_costo: 0, venta_dudosa: 0, perdida: 0 },
    ]);
    expect(r.articulos.map((a: any) => [a.estado, a.id, a.precio, a.costo_unidad, a.ganancia])).toEqual([
      ['dudoso', 4, 1190, 119000, -117810], ['pierde', 2, 9450, 10500, -1050], ['sin_costo', 3, 238, null, null]]);
    const nov = await ver(dueno, '2026-11-15');
    expect([nov.devoluciones, nov.sucursales[0].ganancia]).toEqual([null, 36600]);
    // Guardada: abrir la pantalla solo lee, y sigue siendo solo del dueño y los socios.
    await db.query(`insert into public.ganancia_guardada (cuenta, tipo, mes, datos) values ('GART_CO', 'articulos', '2026-12-01', '{"dias": 7}')`);
    expect(await ver(dueno, '2026-12-15')).toMatchObject({ dias: 7, calculado_en: expect.any(String) });
    expect(await ver(emp)).toBeNull();
    await db.query(`select public.ganancia_guardar_articulos()`); await db.query(`select public.ganancia_guardar_articulos()`);
    expect((await db.query(`select 1 from public.ganancia_guardada where cuenta = 'GART_CO' and tipo = 'articulos'`)).rows.length).toBeGreaterThanOrEqual(2);
    expect((await como(dueno, () => db.query(`select * from public.ganancia_guardada`))).rows).toEqual([]);
    await expect(como(dueno, () => db.query(`select public.ganancia_articulos('GART_CO', '2026-12-01')`))).rejects.toThrow(/permission denied/);
    expect((await db.query<{ r: any[] }>(`select public.ganancia_para_conector('2026-12-01') r`)).rows[0]!.r.map((x) => x.cuenta)).toContain('GART_CO');
  });
  it('informe por Telegram: solo el dueño lo configura, la clave no se devuelve y no se envía dos veces', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('TG_CO', 'Telegram de prueba', 'tienda', 'CO', 'COP', 21) on conflict (slug) do nothing`);
    const CLAVE = `123456789:${'a'.repeat(35)}`, OTRO_BOT = `987654321:${'b'.repeat(35)}`;
    const guardar = (q: string, k: string) => como(q, () => db.query(`select public.app_config_guardar_telegram_clave($1)`, [k]));
    const estado = async (q: string) => (await como(q, () => db.query<{ d: any }>(`select public.app_config_telegram() d`))).rows[0]!.d;
    const horario = (activo: boolean, hora: number) => como(dueno, () => db.query(`select public.app_config_telegram_horario($1, $2)`, [activo, hora]));
    const destino = (g: string, s = ['ventas']) => como(dueno, () => db.query(`select public.app_config_telegram_destino($1, 'TG_CO', $2)`, [g, s]));
    await expect(guardar(otro, CLAVE)).rejects.toThrow(/Solo el dueño/);
    await expect(guardar(dueno, 'hola')).rejects.toThrow(/clave del bot/);
    expect(await estado(otro)).toBeNull();
    await expect(horario(true, 7)).rejects.toThrow(/clave del bot/);
    await guardar(dueno, CLAVE);
    await db.exec(`insert into public.tg_grupos (chat_id, titulo) values (-5, 'Informe'), (-6, 'Bodega')`);
    await expect(horario(true, 7)).rejects.toThrow(/grupo/);
    await expect(destino('-99')).rejects.toThrow(/Buscar grupos/);
    await expect(destino('-5', ['Clave <b>'])).rejects.toThrow(/check/);
    await destino('-5', ['ventas', 'cartera']);
    await destino('-6', ['logistica', 'contabilidad']);
    await destino('-6', ['agotados', 'enlinea']);
    await horario(true, 8);
    const e = await estado(dueno);
    expect(JSON.stringify(e)).not.toContain(CLAVE);
    expect([e.clave, e.activo, e.hora]).toEqual([true, true, 8]);
    const recibe = async () => (await estado(dueno)).destinos.map((d: any) => [d.grupo, d.secciones]).sort();
    expect(await recibe()).toEqual([['-5', ['ventas', 'cartera']], ['-6', ['agotados', 'enlinea']]]);
    // Telegram cambia el número del grupo: el destino lo sigue.
    await db.exec(`update public.tg_grupos set chat_id = -1005 where chat_id = -5`);
    await destino('-6', []);
    expect(await recibe()).toEqual([['-1005', ['ventas', 'cartera']]]);
    // Un envío por día: no se aparta dos veces, se reintenta si falló y nunca si ya salió.
    const reclamar = async (chat = -1005) => (await db.query<{ r: boolean }>(`select public.tg_reclamar($1, 'TG_CO', '2026-12-21') r`, [chat])).rows[0]!.r;
    expect([await reclamar(), await reclamar(), await reclamar(-6)]).toEqual([true, false, true]); // cada grupo por aparte
    await db.exec(`update public.tg_envios set intento_en = now() - interval '1 hour'`);
    expect(await reclamar()).toBe(true);
    await db.exec(`update public.tg_envios set ok = true, intento_en = now() - interval '1 hour'`);
    expect(await reclamar()).toBe(false);
    for (const f of ['tg_clave()', 'tg_reclamar(bigint, text, date)', 'tg_datos(text, date)', 'tg_mas_vendidos(text, date)', 'tg_enviar_programado()']) {
      const r = await db.query<{ a: boolean; b: boolean }>(`select has_function_privilege('authenticated', 'public.${f}', 'execute') a, has_function_privilege('anon', 'public.${f}', 'execute') b`);
      expect(r.rows[0]).toEqual({ a: false, b: false });
    }
    // Clave nueva del mismo bot conserva los grupos; otro bot los borra; quitarla apaga el envío.
    await guardar(dueno, CLAVE.replace(/a$/, 'z'));
    expect((await estado(dueno)).grupos).toHaveLength(2);
    await guardar(dueno, OTRO_BOT);
    expect((await estado(dueno)).grupos).toHaveLength(0);
    await guardar(dueno, '');
    expect([(await estado(dueno)).clave, (await estado(dueno)).activo]).toEqual([false, false]);
  });
  it('Telegram: personas y nota de voz; cambiar la frase descarta el audio guardado', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001';
    const otro = '00000000-0000-0000-0000-000000000002';
    await db.exec(`insert into public.tg_grupos (chat_id, titulo, tipo, voz_archivo) values (77, 'Ana', 'persona', 'audio1')`);
    const voz = (q: string, activa: boolean, t: string) => como(q, () => db.query(`select public.app_config_telegram_voz('77', $1, $2)`, [activa, t]));
    const fila = async () => (await db.query<any>(`select voz, voz_texto, voz_archivo from public.tg_grupos where chat_id = 77`)).rows[0];
    const frase = (await fila()).voz_texto;
    await expect(voz(otro, true, 'x')).rejects.toThrow(/Solo el dueño/);
    await expect(voz(dueno, true, ' ')).rejects.toThrow(/Escribe/);
    await expect(voz(dueno, true, 'a'.repeat(301))).rejects.toThrow(/300/);
    await voz(dueno, false, frase);
    expect(await fila()).toEqual({ voz: false, voz_texto: frase, voz_archivo: 'audio1' });
    await voz(dueno, true, ' Ana,  te envío el informe ');
    expect(await fila()).toEqual({ voz: true, voz_texto: 'Ana, te envío el informe', voz_archivo: null });
    const e = (await como(dueno, () => db.query<{ d: any }>(`select public.app_config_telegram() d`))).rows[0]!.d;
    expect(e.grupos).toEqual([{ id: '77', titulo: 'Ana', tipo: 'persona', voz: true, voz_texto: 'Ana, te envío el informe' }]);
    await expect(como(otro, () => db.query(`select public.app_config_telegram_quitar('77')`))).rejects.toThrow(/Solo el dueño/);
    await como(dueno, () => db.query(`select public.app_config_telegram_quitar('77')`));
    expect(await fila()).toBeUndefined();
    const r = await db.query<{ a: boolean }>(`select has_function_privilege('authenticated', 'public.tg_gemini()', 'execute') a`);
    expect(r.rows[0]!.a).toBe(false);
  });
  it('llamadas de alerta: solo el dueño elige a quién, y no se encienden sin nadie', async () => {
    const dueno = '00000000-0000-0000-0000-000000000001', otro = '00000000-0000-0000-0000-000000000002';
    const persona = (q: string, c: string, u: string, avisos = ['ventas', 'envios']) => como(q, () => db.query(`select public.app_config_llamadas_persona($1, $2, $3)`, [c, u, avisos]));
    const guardar = (q: string, activo: boolean, n = 15) => como(q, () => db.query(`select public.app_config_llamadas_guardar($1, $2)`, [activo, n]));
    const estado = async (q: string) => (await como(q, () => db.query<{ d: any }>(`select public.app_config_llamadas() d`))).rows[0]!.d;
    await db.exec(`insert into public.tg_grupos (chat_id, titulo, tipo) values (88, 'Ana', 'persona'), (89, 'Beto', 'persona'), (-88, 'Grupo', 'grupo')`);
    expect(await estado(otro)).toBeNull();
    await expect(persona(otro, '88', '@ana_demo')).rejects.toThrow(/Solo el dueño/);
    await expect(guardar(otro, false)).rejects.toThrow(/Solo el dueño/);
    await expect(guardar(dueno, true)).rejects.toThrow(/al menos a una persona/);
    await expect(persona(dueno, '88', 'Ana Pérez')).rejects.toThrow(/empieza por @/);
    await expect(persona(dueno, '88', '@ana_demo', ['otra'])).rejects.toThrow(/check/);
    await expect(persona(dueno, '-88', '@grupo_demo')).rejects.toThrow(/ya no está/);
    await persona(dueno, '88', '@ana_demo', ['pauta', 'anuncios', 'ganancia', 'devoluciones', 'wallet']);
    await persona(dueno, '88', 'ana_demo');
    await persona(dueno, '89', '@beto_demo');
    await guardar(dueno, true, 20);
    const e = await estado(dueno);
    expect([e.activo, e.envios, e.personas.map((p: any) => p.usuario).filter(Boolean)]).toEqual([true, 20, ['@ana_demo', '@beto_demo']]);
    await persona(dueno, '88', '@ana_demo', []);
    expect((await estado(dueno)).activo).toBe(true);
    await persona(dueno, '89', '@beto_demo', []); // sin nadie, se apagan
    expect((await estado(dueno)).activo).toBe(false);
    await db.exec(`delete from public.tg_grupos where chat_id in (88, 89, -88)`);
  });
  it('informe por Telegram: metas, cambios por categoría e inventario', async () => {
    await db.exec(`insert into public.effi_accounts (slug, nombre, tipo, pais, divisa, empresa_id) values ('TGD_CO', 'Datos de prueba', 'tienda', 'CO', 'COP', 22) on conflict (slug) do nothing`);
    const datos = async () => (await db.query<{ d: any }>(`select public.tg_datos('TGD_CO', '2026-12-20') d`)).rows[0]!.d;
    expect(await datos()).toMatchObject({ metas: [], categorias: null, quietos: null, agotados: { n: 0, top: [] } });
    const art = (id: number, descripcion: string, categoria: number, stock: number, extra = {}) =>
      ({ id, descripcion, categoria, nombre_categoria: categoria === 1 ? 'NAVIDAD' : 'HOGAR', gestion_stock: 1, stock_empresa: stock, costo_promedio: 10, ...extra });
    await db.query(`select public.inv_guardar_articulos('TGD_CO', $1::jsonb, 1, 1, true)`, [JSON.stringify([
      art(1, 'Luces', 1, 0), art(2, 'Vaso', 2, 10), art(3, 'Florero', 2, 5), art(4, 'Pedido', 2, 0, { stock_en_compras: 9 }),
    ])]);
    await db.query(`select public.inv_guardar_ventas('TGD_CO', 30, $1::jsonb)`, [JSON.stringify([{ articulo: 1, unidades: 30 }, { articulo: 2, unidades: 60, total: 300, sin_iva: 100 }, { articulo: 4, unidades: 30 }])]);
    // 200 de las tiendas + 19 %, y 100 de la página web tal cual.
    expect(Number((await db.query<{ t: string }>(`select total t from public.inv_ventas where cuenta = 'TGD_CO' and dias = 30 and articulo = 2`)).rows[0]!.t)).toBe(338);
    await db.query(`select public.inv_guardar_ventas('TGD_CO', 90, $1::jsonb)`, [JSON.stringify([{ articulo: 1, unidades: 30 }, { articulo: 2, unidades: 60 }, { articulo: 4, unidades: 30 }])]);
    const dia = (d: string, f: unknown[]) => db.query(`select public.asis_guardar_dia('TGD_CO', $1::date, $2::jsonb)`, [d, JSON.stringify(f)]);
    await dia('2026-12-20', [{ sucursal: 1, articulo: 1, unidades: 1, total: 100 }]);
    expect((await datos()).categorias).toBeNull(); // falta contar el día de la semana pasada
    await dia('2026-12-13', [{ sucursal: 1, articulo: 1, unidades: 1, total: 40 }, { sucursal: 1, articulo: 2, unidades: 1, total: 30 }]);
    await db.exec(`insert into public.asis_metas (cuenta, mes, meta, categoria) values ('TGD_CO', '2026-12-01', 500, 1), ('TGD_CO', '2026-12-01', 900, null)`);
    const d = await datos();
    expect(d.metas).toEqual([{ meta: 900, sucursal: null, nombre: null, vendido: null }, { meta: 500, sucursal: null, nombre: 'NAVIDAD', vendido: 166.6 }]);
    expect(d.categorias).toEqual(expect.arrayContaining([{ nombre: 'NAVIDAD', ahora: 119, antes: 47.6 }, { nombre: 'HOGAR', ahora: 0, antes: 35.7 }]));
    const top = async (dd: string) => (await db.query<{ t: any }>(`select public.tg_mas_vendidos('TGD_CO', $1) t`, [dd])).rows[0]!.t;
    expect(await top('2026-12-13')).toEqual([{ nombre: 'Luces', unidades: 1, total: 47.6 }, { nombre: 'Vaso', unidades: 1, total: 35.7 }]);
    expect(await top('2026-12-01')).toEqual([]);
    expect(d.agotados).toEqual({ n: 1, top: [{ nombre: 'Luces', u30: 30 }] }); // lo que ya viene en compras no cuenta
    expect(d.por_agotarse).toEqual({ n: 1, top: [{ nombre: 'Vaso', stock: 10, dias: 5 }] });
    expect(d.quietos).toEqual({ n: 1, valor: 60 }); // 5 × $10 + 19 % de IVA
  });
  it('Lucid Sales: queda solo la última lectura de cada mes, y solo la ve el dueño', async () => {
    const guardar = (v: number, mes = '2026-12-01') => db.query(`select public.lucid_sales_guardar($2::date, $1::jsonb)`, [JSON.stringify({ ventas: v, pedidos: v, anuncios: [] }), mes]);
    await guardar(7, '2026-11-01'); await guardar(1); await guardar(2);
    await expect(guardar(0)).rejects.toThrow('vino en cero'); // una pantalla sin cargar no borra lo bueno
    const ver = async (u: string) => (await como(u, () => db.query<{ d: any }>(`select public.app_lucid_sales() d`))).rows[0]!.d;
    expect(await ver('00000000-0000-0000-0000-000000000001')).toMatchObject([{ mes: '2026-12', ventas: 2, anuncios: [] }, { mes: '2026-11', ventas: 7 }]);
    expect(await ver('00000000-0000-0000-0000-000000000002')).toBeNull();
    expect((await db.query(`select 1 from public.lucid_sales_meses`)).rows).toHaveLength(2);
    for (const f of ['lucid_sales_guardar(date, jsonb)', 'lucid_sales_ver()']) {
      const r = await db.query<{ a: boolean }>(`select has_function_privilege('authenticated', 'public.${f}', 'execute') a`);
      expect(r.rows[0]!.a).toBe(false);
    }
  });
  it('doble factor: la API exige el código a quien lo tiene activado, y a nadie más', async () => {
    const [con, sin] = ['00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a2'];
    await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified'), ($2, 'unverified')", [con, sin]);
    const consultar = async (rol: string, sub: string, aal: string | null) => {
      await db.query("select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claims', $2, false)", [sub, JSON.stringify(aal ? { sub, aal } : {})]);
      await db.exec(`set role ${rol}`);
      try {
        await db.query('select public.app_exigir_codigo()');
      } finally {
        await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claims', '', false)");
      }
    };
    await expect(consultar('authenticated', con, 'aal1')).rejects.toThrow('Falta el código de seguridad');
    await expect(consultar('authenticated', con, null)).rejects.toThrow('Falta el código de seguridad');
    await consultar('authenticated', con, 'aal2');
    await consultar('authenticated', sin, 'aal1'); // alta a medias: no cuenta como activado
    await consultar('anon', '', null);
    await consultar('service_role', '', null);
    const r = await db.query<{ c: string[] }>("select setconfig c from pg_db_role_setting where setrole = 'authenticator'::regrole");
    expect(r.rows[0]!.c).toContain('pgrst.db_pre_request=public.app_exigir_codigo');
  });
});
