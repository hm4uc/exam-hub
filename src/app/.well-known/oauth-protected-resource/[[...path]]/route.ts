import { MCP_PATH, publicOrigin } from '@/server/origin';
import { SUPABASE_URL } from '@/server/supabase/env';

/** RFC 9728: chỉ cho ứng dụng AI biết phải xin quyền ở đâu (OAuth server của Supabase Auth). */
export async function GET(request: Request, { params }: { params: Promise<{ path?: string[] }> }) {
  const { path } = await params;
  if (path?.length && `/${path.join('/')}` !== MCP_PATH) return new Response(null, { status: 404 });
  return Response.json({
    resource: `${publicOrigin(request.headers)}${MCP_PATH}`,
    resource_name: 'Exam Hub',
    authorization_servers: [`${SUPABASE_URL}/auth/v1`],
    bearer_methods_supported: ['header'],
    scopes_supported: ['email'],
  }, { headers: { 'Access-Control-Allow-Origin': '*' } });
}
