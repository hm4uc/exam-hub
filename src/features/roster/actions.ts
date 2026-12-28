'use server';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireTeacher } from '@/server/auth';
import { supabaseServer } from '@/server/supabase/server';
import * as service from './service';

export type Res = { ok: true; message?: string; password?: string } | { ok: false; error: string; fieldErrors?: Record<string, string> };
const uuid = z.string().uuid();
const toRes = (e: { error: string; field?: string }): Res => ({ ok: false, error: e.error, ...(e.field ? { fieldErrors: { [e.field]: e.error } } : {}) });

export async function createClass(_: unknown, form: FormData): Promise<Res> {
  await requireTeacher();
  const name = String(form.get('name') ?? '').trim();
  const res = await service.createClass(await supabaseServer(), { name, school_year: String(form.get('school_year') ?? '') });
  if (!res.ok) return toRes(res);
  revalidatePath('/gv/lop');
  return { ok: true, message: `Đã tạo lớp ${name}.` };
}

export async function renameClass(id: string, name: string): Promise<Res> {
  await requireTeacher();
  if (!uuid.safeParse(id).success) return { ok: false, error: 'Lớp không hợp lệ.' };
  const res = await service.renameClass(await supabaseServer(), id, name);
  if (!res.ok) return toRes(res);
  revalidatePath('/gv/lop');
  return { ok: true };
}

export async function archiveClass(id: string, archived: boolean): Promise<Res> {
  await requireTeacher();
  await service.setClassArchived(await supabaseServer(), id, archived);
  revalidatePath('/gv/lop');
  return { ok: true };
}
