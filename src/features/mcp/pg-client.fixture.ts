// Client Supabase thu nhỏ cho test: dịch chuỗi gọi supabase-js mà các service dùng thành SQL chạy trên PGlite,
// dưới role authenticated và claim của người gọi, nên RLS + trigger thật đều có hiệu lực.
import type { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface Claims { sub: string; client_id?: string }
type Row = Record<string, unknown>;

const json = (v: unknown) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v);

class Query {
  private where: string[] = [];
  private params: unknown[] = [];
  private tail = '';
  private cols: string | null = null;
  private mode: 'many' | 'one' | 'maybe' = 'many';
  private op: { kind: 'select' | 'delete' } | { kind: 'insert'; rows: Row[] } | { kind: 'update'; row: Row } = { kind: 'select' };
  constructor(private run: (sql: string, params: unknown[]) => Promise<Row[]>, private table: string) {}

  select(cols: string) { this.cols = cols; return this; }
  insert(v: Row | Row[]) { this.op = { kind: 'insert', rows: [v].flat() }; return this; }
  update(row: Row) { this.op = { kind: 'update', row }; return this; }
  delete() { this.op = { kind: 'delete' }; return this; }
  eq(c: string, v: unknown) { this.where.push(`${c} = $${this.params.push(v)}`); return this; }
  ilike(c: string, v: string) { this.where.push(`${c} ilike $${this.params.push(v)}`); return this; }
  gte(c: string, v: unknown) { this.where.push(`${c} >= $${this.params.push(v)}`); return this; }
  in(c: string, v: unknown[]) { this.where.push(`${c}::text = any($${this.params.push(v)}::text[])`); return this; }
  is(c: string, _: null) { this.where.push(`${c} is ${_}`); return this; }
  order(c: string, o?: { ascending: boolean }) { this.tail += ` order by ${c} ${o?.ascending === false ? 'desc' : 'asc'}`; return this; }
  limit(n: number) { this.tail += ` limit ${n}`; return this; }
  single() { this.mode = 'one'; return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }

  private sql() {
    // "questions(count)" → [{count}] như PostgREST
    const cols = (this.cols ?? '1').replace(/questions\(count\)/, `(select jsonb_build_array(jsonb_build_object('count', count(*))) from public.questions q where q.exam_id = ${this.table}.id) as questions`);
    const t = `public.${this.table}`, where = this.where.length ? ` where ${this.where.join(' and ')}` : '', ret = ` returning ${cols}`;
    if (this.op.kind === 'insert') {
      const keys = Object.keys(this.op.rows[0]);
      const values = this.op.rows.map((r) => `(${keys.map((k) => `$${this.params.push(k === 'answer' ? JSON.stringify(r[k]) : json(r[k]))}`).join(', ')})`);
      return `insert into ${t} (${keys.join(', ')}) values ${values.join(', ')}${ret}`;
    }
    if (this.op.kind === 'update') {
      const row = this.op.row;
      return `update ${t} set ${Object.keys(row).map((k) => `${k} = $${this.params.push(k === 'answer' ? JSON.stringify(row[k]) : json(row[k]))}`).join(', ')}${where}${ret}`;
    }
    return this.op.kind === 'delete' ? `delete from ${t}${where}${ret}` : `select ${cols} from ${t}${where}${this.tail}`;
  }
  async then<A, B>(ok: (r: { data: unknown; error: unknown; count: number | null }) => A, bad?: (e: unknown) => B) {
    let res: { data: unknown; error: unknown };
    try {
      const rows = await this.run(this.sql(), this.params);
      res = this.mode === 'many' ? { data: rows, error: null }
        : rows.length === 1 || (this.mode === 'maybe' && !rows.length) ? { data: rows[0] ?? null, error: null }
        : { data: null, error: { message: 'cần đúng 1 dòng' } };
    } catch (e) { res = { data: null, error: { message: (e as Error).message, code: (e as { code?: string }).code } }; }
    return Promise.resolve({ ...res, count: Array.isArray(res.data) ? res.data.length : null }).then(ok, bad);
  }
}

/** claims = null: service role (bỏ qua RLS). */
export function pgClient(db: PGlite, claims: Claims | null): SupabaseClient {
  const run = (sql: string, params: unknown[]) => db.transaction(async (tx) => {
    await tx.query(`select set_config('test.uid', $1, true), set_config('test.jwt', $2, true)`, [claims?.sub ?? '', JSON.stringify(claims ?? {})]);
    if (claims) await tx.exec('set local role authenticated');
    const { rows } = await tx.query<Row>(sql, params);
    // timestamptz → chuỗi ISO như PostgREST trả về
    return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString().replace('Z', '+00:00') : v])));
  });
  return {
    from: (t: string) => new Query(run, t),
    rpc: async (fn: string, args: Row) => {
      const keys = Object.keys(args);
      try {
        const rows = await run(`select * from public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')})`, Object.values(args));
        // hàm trả một giá trị: PostgREST trả thẳng giá trị đó
        return { data: rows.length === 1 && fn in rows[0] ? rows[0][fn] : rows, error: null };
      }
      catch (e) { return { data: null, error: { message: (e as Error).message } }; }
    },
  } as unknown as SupabaseClient;
}
