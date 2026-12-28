import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';

// Nghiệp vụ Lớp dùng chung cho web (Server Action) và AI (MCP). Quyền do RLS quyết định theo `db`.

type ClassResult = { ok: true; id: string } | { ok: false; error: string; field?: 'name' | 'school_year' };

const checkName = (name: string): ClassResult | null =>
  !name ? { ok: false, error: 'Vui lòng nhập tên lớp.', field: 'name' }
  : name.length > 60 ? { ok: false, error: 'Tên lớp tối đa 60 ký tự.', field: 'name' }
  : null;

const dbError = (code: string | undefined, fallback: string): ClassResult =>
  code === '23505' ? { ok: false, error: 'Đã có lớp trùng tên trong năm học này.', field: 'name' } : { ok: false, error: fallback };

export async function createClass(db: SupabaseClient, input: { name: string; school_year: string | null }): Promise<ClassResult> {
  const name = input.name.trim(), school_year = input.school_year?.trim() || null;
  const bad = checkName(name);
  if (bad) return bad;
  if (school_year && school_year.length > 20) return { ok: false, error: 'Năm học tối đa 20 ký tự.', field: 'school_year' };
  const { data, error } = await db.from('classes').insert({ name, school_year }).select('id').single();
  return error || !data ? dbError(error?.code, 'Chưa tạo được lớp.') : { ok: true, id: data.id };
}

export async function renameClass(db: SupabaseClient, id: string, rawName: string): Promise<ClassResult> {
  const name = rawName.trim();
  const bad = checkName(name);
  if (bad) return bad;
  const { error } = await db.from('classes').update({ name }).eq('id', id);
  return error ? dbError(error.code, 'Chưa đổi được tên lớp.') : { ok: true, id };
}

export async function setClassArchived(db: SupabaseClient, id: string, archived: boolean): Promise<boolean> {
  const { error } = await db.from('classes').update({ archived_at: archived ? new Date().toISOString() : null }).eq('id', id);
  return !error;
}
