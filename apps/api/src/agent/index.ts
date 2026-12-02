// Agent orchestrator — ReAct loop with tool execution
import { getOpenAIClient, tenantModel } from "../lib/openai";
import { getAdminClient } from "../lib/supabase";
import { toolRegistry, type ToolContext } from "./tools/registry";
import { buildSystemPrompt } from "./prompts/system";
import type OpenAI from "openai";

const MAX_TOOL_ITERATIONS = 5;

export interface AgentParams {
  tenantId: string;
  sessionId: string;
  contactId?: string;
  tenantName: string;
  tenantPlan: string;
  userMessage: string;
}

export interface AgentResult {
  message: string;
  toolCalls: { name: string; result: unknown }[];
  tokensInput: number;
  tokensOutput: number;
}

/**
 * Load the last N messages from a chat session for context.
 */
async function loadHistory(
  supabase: any,
  sessionId: string,
  tenantId: string,
  limit: number = 10,
): Promise<OpenAI.Chat.Completions.ChatCompletionMessageParam[]> {
  const { data, error } = await supabase
    .from("messages")
    .select("role, content, tool_calls, tool_call_id")
    .eq("session_id", sessionId)
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error || !data) return [];

  return data
    .reverse()
    .filter((msg: any) => msg.role === "user" || msg.role === "assistant")
    .filter((msg: any) => msg.content) // skip empty assistant messages (tool-only turns)
    .map((msg: any) => ({
      role: msg.role as "user" | "assistant",
      content: msg.content,
    }));
}

/**
 * Run the ReAct agent loop.
 *
 * 1. Load conversation history
 * 2. Build messages: system prompt + history + user message
 * 3. Loop: call LLM → execute tool calls → append results → repeat
 * 4. Return final assistant message
 */
export async function runAgent(params: AgentParams): Promise<AgentResult> {
  const {
    tenantId,
    sessionId,
    contactId,
    tenantName,
    tenantPlan,
    userMessage,
  } = params;

  const openai = getOpenAIClient();
  const supabase = getAdminClient();
  const model = tenantModel(tenantPlan);

  // Build context
  const now = new Date().toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    dateStyle: "full",
    timeStyle: "short",
  });

  const systemPrompt = buildSystemPrompt(tenantName, now);

  // Load conversation history
  const history = await loadHistory(supabase, sessionId, tenantId, 10);

  // Assemble messages
  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: systemPrompt },
    ...history,
    { role: "user", content: userMessage },
  ];

  // Tool context for handlers
  const toolCtx: ToolContext = {
    tenantId,
    sessionId,
    contactId,
    supabase,
  };

  // Get tool schemas
  const tools = toolRegistry.getSchemas();

  // ReAct loop
  let iteration = 0;
  let totalTokensInput = 0;
  let totalTokensOutput = 0;
  const executedToolCalls: { name: string; result: unknown }[] = [];

  while (iteration < MAX_TOOL_ITERATIONS) {
    const completion = await openai.chat.completions.create({
      model,
      messages,
      tools: tools.length > 0 ? tools : undefined,
      temperature: 0.3,
      max_tokens: 1024,
    });

    // Track token usage
    totalTokensInput += completion.usage?.prompt_tokens ?? 0;
    totalTokensOutput += completion.usage?.completion_tokens ?? 0;

    const choice = completion.choices[0];

    // If no tool calls, we have the final response
    if (!choice.message.tool_calls || choice.message.tool_calls.length === 0) {
      return {
        message:
          choice.message.content || "Maaf, saya tidak bisa merespons saat ini.",
        toolCalls: executedToolCalls,
        tokensInput: totalTokensInput,
        tokensOutput: totalTokensOutput,
      };
    }

    // Execute tool calls
    const toolResults: OpenAI.Chat.Completions.ChatCompletionMessageParam[] =
      [];

    for (const tc of choice.message.tool_calls) {
      const toolName = tc.function.name;

      if (!toolRegistry.has(toolName)) {
        toolResults.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({ error: `Tool "${toolName}" not found` }),
        });
        continue;
      }

      const tool = toolRegistry.get(toolName);

      try {
        const args = tool.parameters.parse(JSON.parse(tc.function.arguments));
        const result = await tool.handler(args, toolCtx);

        executedToolCalls.push({ name: toolName, result });

        toolResults.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify(result),
        });
      } catch (e) {
        console.error(`[Agent] Tool "${toolName}" error:`, e);
        toolResults.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            error: e instanceof Error ? e.message : "Tool execution failed",
          }),
        });
      }
    }

    // Append assistant message with tool calls + tool results
    messages.push(choice.message);
    messages.push(...toolResults);

    iteration++;
  }

  // Max iterations reached — return whatever we have
  return {
    message:
      "Maaf, saya membutuhkan waktu lebih lama dari biasanya. Bisa tolong ulangi pertanyaan Anda?",
    toolCalls: executedToolCalls,
    tokensInput: totalTokensInput,
    tokensOutput: totalTokensOutput,
  };
}
