'use server';
import { revalidatePath } from 'next/cache';
import { requireTeacher } from '@/server/auth';
import { supabaseServer } from '@/server/supabase/server';
import { recordTrace } from '@/server/trace';

export async function disconnectAi(clientId: string): Promise<{ ok: boolean }> {
  const me = await requireTeacher();
  const { error } = await (await supabaseServer()).auth.oauth.revokeGrant({ clientId });
  if (error) return { ok: false };
  void recordTrace({ category: 'admin', event: 'mcp_disconnected', user_id: me.id, username: me.username, path: '/gv/ket-noi-ai', meta: { client_id: clientId } });
  revalidatePath('/gv/ket-noi-ai');
  return { ok: true };
}
