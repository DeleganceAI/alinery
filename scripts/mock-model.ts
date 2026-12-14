// A fake OpenAI-compatible model endpoint, for looking at how a session shows a model that stalls, times out or fails.
// It is a test aid, not part of the product, and nothing in the app or the gate runs it.
//
//   bun scripts/mock-model.ts            (port 8791, or PORT=...)
//
// Then add it in Settings as a custom provider and pick a model; the model decides what the endpoint does:
//
//   mock:
//     baseUrl: http://127.0.0.1:8791/v1
//     apiKey: x
//     models:
//       - { id: mock-ok, reasoning: false, contextWindow: 128000, maxTokens: 8192 }
//       - { id: mock-stall, reasoning: false, contextWindow: 128000, maxTokens: 8192 }
//       - { id: mock-timeout, reasoning: false, contextWindow: 128000, maxTokens: 8192 }
//       - { id: mock-flaky, reasoning: false, contextWindow: 128000, maxTokens: 8192 }
//       - { id: mock-error, reasoning: false, contextWindow: 128000, maxTokens: 8192 }
//
// mock-timeout and mock-flaky fail after about two seconds with a timeout message, so the retry rows and the final
// error can be seen without waiting out the real stream timeout. mock-stall never fails: an HTTP reply that goes
// quiet midway is not cut by that timeout, so it shows the quiet-model warning and its Try again for as long as you leave it.
const MODELS = {
  "mock-ok": "answers normally",
  "mock-stall": "writes a few words, then goes silent with the connection open (the waiting clock)",
  "mock-timeout": "writes a few words, then fails with a timeout, every time (retry rows, then the final timeout error)",
  "mock-flaky": "fails with a timeout twice, then answers (retry rows, then recovery)",
  "mock-error": "writes a few words, then fails with a 503-style error, every time (retry rows in the provider's words)",
} as const;
const WORDS = "Here is the start of a reply that will not get much further than this".split(" ");
let flakyFailures = 0;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const chunk = (model: string, delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: "mock", object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

Bun.serve({
  port: Number(process.env.PORT ?? 8791),
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path.endsWith("/models")) return Response.json({ object: "list", data: Object.keys(MODELS).map((id) => ({ id, object: "model" })) });
    if (!path.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
    const model = String(((await req.json()) as { model?: unknown }).model);
    console.log(new Date().toISOString().slice(11, 19), model);
    const enc = new TextEncoder();
    const body = new ReadableStream({
      async start(c) {
        const say = (s: string) => c.enqueue(enc.encode(s));
        const fail = (message: string) => (say(`data: ${JSON.stringify({ error: { message, type: "server_error" } })}\n\n`), c.close());
        say(chunk(model, { role: "assistant", content: "" }));
        const ok = model === "mock-ok" || (model === "mock-flaky" && flakyFailures >= 2);
        for (const word of ok ? [...WORDS.slice(0, 4), "reply,", "and", "this", "time", "it", "finished."] : WORDS.slice(0, 6)) {
          say(chunk(model, { content: `${word} ` }));
          await sleep(120);
        }
        if (ok) {
          if (model === "mock-flaky") flakyFailures = 0;
          say(chunk(model, {}, "stop"));
          say("data: [DONE]\n\n");
          return c.close();
        }
        if (model === "mock-stall") return; // open and silent until the client gives up
        if (model === "mock-flaky") flakyFailures++;
        await sleep(1500);
        fail(model === "mock-error" ? "503 Service unavailable: the model is overloaded" : "upstream request timed out");
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
  },
});
console.log(`mock model endpoint on http://127.0.0.1:${process.env.PORT ?? 8791}/v1`);
for (const [id, what] of Object.entries(MODELS)) console.log(`  ${id}: ${what}`);
