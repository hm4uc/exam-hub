import 'server-only';
import { createClient } from '@supabase/supabase-js';
import { SUPABASE_ANON_KEY, SUPABASE_URL } from './env';

/** Client mang đúng danh tính của access token (AI gọi qua MCP): mọi truy vấn đi qua RLS của người đó. */
export const supabaseWithToken = (token: string) => createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { accessToken: async () => token });

/** Client ẩn danh chỉ để kiểm tra token (giữ lại giữa các request để tái dùng JWKS đã tải). */
let verifier: ReturnType<typeof createClient> | null = null;
export const supabaseVerifier = () => (verifier ??= createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } }));
