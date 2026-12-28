// CSDL thử: Postgres WASM (PGlite) + các schema Supabase giả lập tối thiểu + toàn bộ migration thật.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const STUBS = `
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), raw_user_meta_data jsonb default '{}');
create table auth.sessions (id uuid primary key default gen_random_uuid(), user_id uuid);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('test.jwt', true), ''), '{}')::jsonb $$;
grant usage on schema auth to anon, authenticated, service_role;
create schema storage;
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:greatest(array_length(string_to_array(name, '/'), 1) - 1, 0)] $$;
create table storage.buckets (id text primary key, name text, public boolean);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
alter table storage.objects enable row level security;
create schema cron;
create function cron.schedule(a text, b text, c text) returns int language sql as $$ select 1 $$;
`;

export async function createTestDb(): Promise<PGlite> {
  const db = new PGlite();
  // PGlite không có pg_cron: bỏ câu create extension, giữ phần còn lại.
  await db.exec(STUBS);
  const dir = join(__dirname, '..', 'migrations');
  for (const f of readdirSync(dir).sort()) {
    const sql = readFileSync(join(dir, f), 'utf8').replace(/create extension if not exists pg_cron[^;]*;/, '');
    await db.exec(sql);
  }
  // Supabase cấp sẵn quyền bảng cho anon/authenticated (RLS mới là lớp chặn).
  await db.exec(`grant usage on schema public to anon, authenticated;
                 grant all on all tables in schema public to anon, authenticated;
                 grant usage on schema storage to anon, authenticated;
                 grant all on all tables in schema storage to anon, authenticated;`);
  return db;
}
