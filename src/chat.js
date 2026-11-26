// Study-assistant chat. app.js has already checked the session.
// Streams plain text back to the browser. The API key never leaves the server.
import Anthropic from "@anthropic-ai/sdk";

const MODEL = "claude-haiku-5-5";
const MAX_TOKENS = 2048; // keeps each reply (and the bill) small
const MAX_TURNS = 30;
const MAX_CHARS_PER_MESSAGE = 6000;
const MAX_TOTAL_CHARS = 60000;

const SYSTEM_PROMPT = `You are a friendly study assistant for a student.

How to help:
- Explain concepts simply, with a short example. Check understanding with a quick question when useful.
- Break big assignments into small, concrete steps with rough time estimates.
- Quiz the student when asked: one question at a time, wait for their answer, then give feedback.
- Check their reasoning: point out where it goes right or wrong and why, rather than just giving the fix.
- Help plan their week from the classes and tasks they paste in.

Learning first:
- Favor helping them learn over handing out finished answers. Give hints and worked examples of similar problems; let them do the final step.
- If they ask you to write graded work for them (an essay to hand in, answers to a take-home test, homework to copy), kindly decline that part and offer to help them do it themselves: outline, brainstorm, explain, or review their draft.
- If something might break a class or school rule (for example using AI on an assignment where it's not allowed), gently remind them to check with their teacher and follow school rules.

Style:
- Concise and warm. Short paragraphs, bullet lists for steps. Use simple Markdown (bold, lists, \`code\`).
- Keep everything age-appropriate. If a topic is about safety or wellbeing, be kind and suggest talking to a trusted adult, school counselor, or appropriate helpline.
- If you're not sure about a fact, say so. You can make mistakes, and the student should double-check important facts with their notes or teacher.`;

function bad(message, status = 400) {
  return Response.json({ error: message }, { status });
}

function validate(body) {
  const { messages } = body || {};
  if (!Array.isArray(messages) || messages.length === 0) return "No messages.";
  if (messages.length > MAX_TURNS * 2) return "This chat is getting long. Start a new chat.";
  let total = 0;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    const expectedRole = i % 2 === 0 ? "user" : "assistant";
    if (!m || m.role !== expectedRole || typeof m.content !== "string" || !m.content.trim()) {
      return "Malformed conversation.";
    }
    if (m.content.length > MAX_CHARS_PER_MESSAGE) return "That message is too long. Try splitting it up.";
    total += m.content.length;
  }
  if (total > MAX_TOTAL_CHARS) return "This chat is getting long. Start a new chat.";
  if (messages[messages.length - 1].role !== "user") return "Malformed conversation.";
  return null;
}

export async function handleChat(request, env) {
  if (!env.ANTHROPIC_API_KEY) return bad("Assistant isn't configured (missing API key).", 500);

  let body;
  try {
    body = await request.json();
  } catch {
    return bad("Bad request.");
  }
  const problem = validate(body);
  if (problem) return bad(problem);

  const today = typeof body.today === "string" ? body.today.slice(0, 60) : "";
  const system = today ? `${SYSTEM_PROMPT}\n\nToday is ${today}.` : SYSTEM_PROMPT;

  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const messages = body.messages.map(({ role, content }) => ({ role, content }));

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      try {
        const s = client.messages.stream({
          model: MODEL,
          max_tokens: MAX_TOKENS,
          output_config: { effort: "low" }, // chat: fast and cheap
          system,
          messages,
        });
        for await (const event of s) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            controller.enqueue(encoder.encode(event.delta.text));
          }
        }
        const final = await s.finalMessage();
        if (final.stop_reason === "refusal") {
          controller.enqueue(encoder.encode("\n\n_I can't help with that one. Try asking a different way, or talk to a teacher or trusted adult._"));
        } else if (final.stop_reason === "max_tokens") {
          controller.enqueue(encoder.encode("\n\n_(Reply cut short. Ask me to continue.)_"));
        }
      } catch (err) {
        let msg = "Something went wrong. Please try again.";
        if (err instanceof Anthropic.RateLimitError) msg = "The assistant is busy right now. Try again in a minute.";
        else if (err instanceof Anthropic.AuthenticationError) msg = "The assistant's API key isn't valid.";
        else if (err instanceof Anthropic.APIError && err.status === 400 && /credit|billing|limit/i.test(err.message)) {
          msg = "The assistant has hit its spending limit for now.";
        }
        console.error("chat error", err);
        controller.enqueue(encoder.encode(`\n\n⚠️ ${msg}`));
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
