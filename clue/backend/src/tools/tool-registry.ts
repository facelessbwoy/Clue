/**
 * Backend tool contracts and registry. Tool implementations are trusted backend
 * code; registration does not imply sandboxing or permission to execute.
 */
import { z } from 'zod';

export const toolRiskSchema = z.enum(['read', 'write', 'network', 'external']);
export interface ToolExecutionContext {
  readonly userId: string;
  readonly sessionId: string;
  readonly signal: AbortSignal;
  readonly approved: boolean;
}
export interface ToolDefinition<I = unknown, O = unknown> {
  readonly id: string;
  readonly version: string;
  readonly description: string;
  readonly risk: z.infer<typeof toolRiskSchema>;
  readonly inputSchema: z.ZodType<I>;
  readonly inputJsonSchema: Readonly<Record<string, unknown>>;
  readonly execute: (input: I, context: ToolExecutionContext) => Promise<O>;
}
export interface ToolDescriptor {
  readonly id: string;
  readonly version: string;
  readonly description: string;
  readonly risk: z.infer<typeof toolRiskSchema>;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}
export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();
  register(tool: ToolDefinition): void {
    if (!/^[a-z][a-z0-9_.-]{1,100}$/.test(tool.id) || this.tools.has(tool.id)) {
      throw new Error('invalid_or_duplicate_tool');
    }
    if (!tool.version.trim() || !tool.description.trim()) throw new Error('invalid_tool_metadata');
    this.tools.set(tool.id, Object.freeze({ ...tool }));
  }
  unregister(id: string): boolean { return this.tools.delete(id); }
  list(): readonly ToolDescriptor[] {
    return [...this.tools.values()].sort((a, b) => a.id.localeCompare(b.id)).map((tool) => ({
      id: tool.id, version: tool.version, description: tool.description, risk: tool.risk,
      inputSchema: tool.inputJsonSchema,
    }));
  }
  get(id: string): ToolDefinition | undefined { return this.tools.get(id); }
  async execute(id: string, input: unknown, context: ToolExecutionContext): Promise<unknown> {
    const tool = this.tools.get(id);
    if (!tool) throw new Error('tool_not_found');
    if (tool.risk !== 'read' && !context.approved) throw new Error('tool_approval_required');
    const parsed = tool.inputSchema.parse(input);
    if (context.signal.aborted) throw new Error('tool_execution_aborted');
    return tool.execute(parsed, context);
  }
}
