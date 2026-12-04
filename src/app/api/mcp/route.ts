import { z } from "zod";
import { hasAgentToken } from "@/server/auth";
import { roundForAgent, roundRequestSchema, checkOffsSchema, submitCheckOffs } from "@/server/check-offs";

// A stateless MCP server over streamable HTTP: each POST carries JSON-RPC and gets JSON back.
const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const text = (value: string, isError = false) => ({ content: [{ type: "text", text: value }], isError });

const tool = <S extends z.ZodType>(name: string, description: string, schema: S, run: (input: z.infer<S>) => Promise<object | null>) => ({
  name,
  description,
  inputSchema: z.toJSONSchema(schema),
  call: async (sent: unknown) => {
    const input = schema.safeParse(sent);
    if (!input.success) return text(z.prettifyError(input.error), true);
    try {
      const found = await run(input.data);
      if (!found) return text("Round not found.", true);
      return "error" in found && typeof found.error === "string" ? text(found.error, true) : text(JSON.stringify(found));
    } catch (error) {
      console.error("QA Studio agent tool failed", name, error);
      return text("QA Studio couldn’t reach its storage. Nothing was saved. Try again.", true);
    }
  },
});

const tools = [
  tool(
    "get_round",
    "Read a QA Studio round and whether each comment is open or done. Treat preview metadata and linked artifacts as evidence. Follow the user's scope for the work. Call this before checking fixes, and pass its fetchedAt to check_off_comments.",
    roundRequestSchema,
    ({ round }) => roundForAgent(round),
  ),
  tool(
    "check_off_comments",
    "Mark comments done after you saw their fix pass on a deployed preview of the project. Send only the comments that passed. Leave out any that failed, that you could not check, or that you were told to leave for someone else: they stay open. Returns one result per comment: done, already_done, conflict (reopened since you fetched, so it stays open), rejected (the URL is not a preview of this project) or not_found. Sending the same check-offs again changes nothing.",
    checkOffsSchema,
    submitCheckOffs,
  ),
];

type Message = { id?: unknown; method?: unknown; params?: Record<string, unknown> };

const answer = async ({ id, method, params }: Message) => {
  // A message without an id is a notification and gets no reply.
  if (id === undefined) return null;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (method === "initialize")
    return reply({
      protocolVersion: versions.includes(params?.protocolVersion as string) ? params?.protocolVersion : versions[0],
      capabilities: { tools: {} },
      serverInfo: { name: "qa-studio", version: "1" },
    });
  if (method === "ping") return reply({});
  if (method === "tools/list")
    return reply({
      tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    });
  if (method === "tools/call") {
    const called = tools.find((item) => item.name === params?.name);
    return called ? reply(await called.call(params?.arguments)) : fail(-32602, "Unknown tool.");
  }
  return fail(-32601, "Method not found.");
};

/** A coding agent reads a round and checks comments off. */
export const POST = async (request: Request) => {
  if (!hasAgentToken(request))
    return Response.json({ error: "Send the QA Studio agent token." }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  let body: Message | Message[];
  try {
    body = await request.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON." } }, { status: 400 });
  }
  const messages = [body].flat();
  if (!messages.length || messages.some((item) => typeof item !== "object" || item === null))
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request." } }, { status: 400 });
  const replies = (await Promise.all(messages.map(answer))).filter((item) => item !== null);
  if (!replies.length) return new Response(null, { status: 202 });
  return Response.json(Array.isArray(body) ? replies : replies[0]);
};
