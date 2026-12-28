import 'server-only';
import type { McpServer } from '@modelcontextprotocol/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { recordTrace } from '@/server/trace';
import type { Actor } from './auth';

// Khung chung cho các công cụ MCP: đọc CSDL, báo lỗi cho AI hiểu, ghi nhật ký mỗi lần thay đổi dữ liệu.

export const Id = (what: string) => z.uuid().describe(`ID của ${what}`);
export const contains = (search: string) => `%${search.trim().replace(/[\\%_]/g, '\\$&')}%`;

class ToolError extends Error {}
export const fail = (message: string): never => { throw new ToolError(message); };
/** Lỗi đọc CSDL không được biến thành "không có dữ liệu" (AI sẽ tưởng là chưa có và tạo trùng). */
export function read<T>(r: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (r.error) { console.error('MCP đọc CSDL lỗi:', r.error.message); fail('Chưa đọc được dữ liệu. Hãy thử lại sau ít phút.'); }
  return r.data as NonNullable<T>;
}
/** Một dòng theo id; không có (hoặc không thuộc giáo viên này, do RLS) thì báo không tìm thấy. */
export function readOne<T>(r: { data: T; error: { message: string } | null }, what: string): NonNullable<T> {
  return read(r) ?? fail(`Không tìm thấy ${what}.`);
}

export interface Count { assignment_id: string; total: number; submitted: number }
export const attemptCounts = async (db: SupabaseClient, examId?: string) => read(await db.rpc('attempt_counts', { p_exam: examId ?? null })) as Count[];

export interface Kit { db: SupabaseClient; actor: Actor; origin: string; tool: ReturnType<typeof makeTool> }

export function makeTool(server: McpServer, actor: Actor, clientId: string) {
  return function tool<S extends z.ZodRawShape>(
    name: string,
    def: { title: string; description: string; input: S; write?: boolean; overwrites?: boolean },
    run: (args: z.output<z.ZodObject<S>>) => Promise<Record<string, unknown>>,
  ) {
    server.registerTool(name, {
      title: def.title,
      description: def.description,
      inputSchema: z.object(def.input),
      annotations: { readOnlyHint: !def.write, destructiveHint: !!def.overwrites, idempotentHint: !def.write, openWorldHint: false },
    }, async (args) => {
      let result: Record<string, unknown> | null = null, error = '';
      try {
        result = await run(args as z.output<z.ZodObject<S>>);
      } catch (e) {
        if (!(e instanceof ToolError)) console.error(`MCP ${name} lỗi:`, e);
        error = e instanceof ToolError ? e.message : 'Hệ thống gặp lỗi. Hãy thử lại sau ít phút.';
      }
      if (def.write) {
        const id = result?.exam_id ?? result?.id;
        await recordTrace({
          level: error ? 'warn' : 'info', category: 'admin', event: 'mcp_write', user_id: actor.id, username: actor.username, path: '/api/mcp',
          message: error ? `${def.title}: ${error}` : def.title,
          meta: { tool: name, client_id: clientId, ...(typeof id === 'string' ? { id } : {}) },
        });
      }
      return { content: [{ type: 'text' as const, text: error || JSON.stringify(result) }], ...(error ? { isError: true } : {}) };
    });
  };
}
