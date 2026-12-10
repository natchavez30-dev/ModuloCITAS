// Supabase "de mentira" SOLO para pruebas: usa el Postgres local real (con la migración aplicada)
// y simula Auth. Imita la parte de supabase-js que usan las Edge Functions.
import pg from 'npm:pg';

const pool = new pg.Pool({ max: 8 });
const TABLAS = new Set(['perfiles']);
const IDENT = /^[a-z_]+$/;

type Opts = { global?: { headers?: Record<string, string> } };

export function createClient(_url: string, key: string, opts: Opts = {}) {
  const esServicio = key === 'SERVICE_KEY';
  const bearer = (opts.global?.headers?.Authorization ?? '').replace(/^Bearer /i, '');

  async function correr(sql: string, params: unknown[]) {
    const c = await pool.connect();
    try {
      if (esServicio) return await c.query(sql, params);
      await c.query('begin');
      await c.query('set local role authenticated');
      await c.query("select set_config('request.jwt.claim.sub', $1, true)", [bearer]);
      try {
        const r = await c.query(sql, params);
        await c.query('commit');
        return r;
      } catch (e) { await c.query('rollback'); throw e; }
    } finally { c.release(); }
  }

  function from(tabla: string) {
    if (!TABLAS.has(tabla)) throw new Error('tabla no simulada: ' + tabla);
    const filtros: string[] = []; const params: unknown[] = []; let limite = 1000; let cols = '*';
    const b: any = {
      select(c: string) { cols = c.split(',').map((x) => x.trim()).filter((x) => IDENT.test(x)).join(',') || '*'; return b; },
      eq(col: string, v: unknown) { if (!IDENT.test(col)) throw new Error('col'); params.push(v); filtros.push(`${col} = $${params.length}`); return b; },
      in(col: string, vs: unknown[]) { if (!IDENT.test(col)) throw new Error('col'); params.push(vs); filtros.push(`${col}::text = any($${params.length}::text[])`); return b; },
      limit(n: number) { limite = n; return b; },
      then(ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) {
        const sql = `select ${cols} from public.${tabla}${filtros.length ? ' where ' + filtros.join(' and ') : ''} limit ${limite}`;
        return correr(sql, params).then((r) => ({ data: r.rows, error: null }), (e) => ({ data: null, error: { code: e.code, message: e.message } })).then(ok, fail);
      },
    };
    return b;
  }

  async function rpc(nombre: string, args: Record<string, unknown> = {}) {
    if (!IDENT.test(nombre)) throw new Error('rpc');
    const claves = Object.keys(args);
    const sql = `select * from public.${nombre}(${claves.map((k, i) => `${k} => $${i + 1}`).join(', ')})`;
    try {
      const r = await correr(sql, claves.map((k) => args[k]));
      return { data: r.rows, error: null };
    } catch (e) { const x = e as { code?: string; message?: string }; return { data: null, error: { code: x.code, message: x.message } }; }
  }

  const auth = {
    async getUser(jwt: string) {
      const r = await pool.query('select id from auth.users where id::text = $1 and not baneado', [jwt]);
      return r.rows[0] ? { data: { user: { id: r.rows[0].id } }, error: null } : { data: { user: null }, error: { message: 'jwt inválido' } };
    },
    admin: {
      async createUser(a: { email: string; password: string }) {
        const r = await pool.query('insert into auth.users (email, password) values ($1, $2) returning id', [a.email, a.password]);
        return { data: { user: { id: r.rows[0].id } }, error: null };
      },
      async updateUserById(id: string, a: { email?: string; password?: string; ban_duration?: string }) {
        if (a.email) await pool.query('update auth.users set email=$2 where id=$1', [id, a.email]);
        if (a.password) await pool.query('update auth.users set password=$2 where id=$1', [id, a.password]);
        if (a.ban_duration) await pool.query('update auth.users set baneado=$2 where id=$1', [id, a.ban_duration !== 'none']);
        return { data: {}, error: null };
      },
      async deleteUser(id: string) {
        await pool.query('delete from auth.users where id=$1', [id]);
        return { data: {}, error: null };
      },
    },
  };
  return { from, rpc, auth };
}
export type SupabaseClient = ReturnType<typeof createClient>;
