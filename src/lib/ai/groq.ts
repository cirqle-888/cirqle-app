/**
 * Generic Groq chat-completions caller — the ONE place that knows how to
 * talk to Groq (auth, retry-on-429, error surfacing, JSON extraction).
 * Every AI-parsing feature (request capture, offer product bulk-paste, ...)
 * builds on this instead of each making its own HTTP call, so there is
 * exactly one provider integration to swap if it ever needs to change again
 * (already swapped once: Gemini → Groq).
 *
 * Free tier, no billing required — get a key at console.groq.com/keys.
 */

export async function callGroqJSON(
  systemPrompt: string,
  userText: string,
  opts?: { model?: string; maxTokens?: number },
): Promise<any> {
  const raw = (await groqContent(systemPrompt, userText, opts)) || '{}'
  const match = raw.match(/\{[\s\S]*\}/)
  try { return JSON.parse(match ? match[0] : raw) } catch { return {} }
}

/**
 * The model's answer as plain text, for long free-form writing (Prompt
 * Studio's "Generate here"). Asking for JSON there breaks on the quotes and
 * line breaks a long answer is full of; plain text cannot.
 */
export async function callGroqText(
  systemPrompt: string,
  userText: string,
  opts?: GroqOpts,
): Promise<string> {
  return (await groqContent(systemPrompt, userText, opts)).trim()
}

interface GroqOpts {
  model?: string; maxTokens?: number; temperature?: number
  /** Reasoning models only: how much hidden thinking to spend (low keeps long answers inside the token limit). */
  reasoningEffort?: 'low' | 'medium' | 'high'
}

/** One chat completion: the reply text with any leaked <think> block removed. */
async function groqContent(
  systemPrompt: string,
  userText: string,
  opts?: GroqOpts,
): Promise<string> {
  const key = process.env.GROQ_API_KEY
  if (!key) throw new Error('AI parsing is not configured (set GROQ_API_KEY).')
  // Default to a NON-reasoning instruct model: it answers this extraction task
  // in ~57 tokens and stops cleanly. Reasoning models (Qwen3, gpt-oss) spend
  // the whole budget on hidden thinking and return EMPTY content — measured:
  // qwen3.6-27b burned 1200/1200 tokens and produced nothing.
  // Override per-deployment with GROQ_MODEL; Groq retires model ids regularly,
  // so check console.groq.com/docs/models if a 404 appears.
  // 14 Nov 2026: Groq retired llama-3.3-70b-versatile and every AI feature answered 404.
  // gpt-oss-120b was checked against this app's own prompts (JSON back in ~2s, correct answers);
  // the reasoning-model handling below gives it the headroom the note above warns about.
  const model = opts?.model || process.env.GROQ_MODEL || 'openai/gpt-oss-120b'

  // Reasoning models emit <think> chain-of-thought and accept reasoning_format
  // to suppress it. Plain instruct models REJECT that parameter outright
  // ("`reasoning_format` is not supported with this model", HTTP 400), so only
  // send it where it applies — otherwise setting GROQ_MODEL to an instruct
  // model hard-fails every AI call.
  const isReasoning = /qwen|gpt-oss|deepseek-r1|reason/i.test(model)
  // Reasoning models need headroom for the hidden thinking on top of the answer.
  const maxTokens = opts?.maxTokens ?? (isReasoning ? 2048 : 300)

  // Deliberately NOT using response_format: { type: 'json_object' } — Groq
  // enforces that strictly server-side and a leaked <think> block fails the
  // validation with a hard 400. Instead: prompt-instruct JSON-only output and
  // parse leniently below. Soft failure (empty object) beats a hard error.
  let sendEffort = isReasoning && !!opts?.reasoningEffort
  const buildBody = (withReasoningFormat: boolean) => JSON.stringify({
    model,
    temperature: opts?.temperature ?? 0,
    max_tokens: maxTokens,
    ...(withReasoningFormat ? { reasoning_format: 'hidden' } : {}),
    ...(sendEffort ? { reasoning_effort: opts?.reasoningEffort } : {}),
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userText },
    ],
  })

  const url = 'https://api.groq.com/openai/v1/chat/completions'
  // A stalled connection would otherwise hold the caller until the platform
  // kills the function, with no message to the user.
  const TIMEOUT_MS = 20_000
  const post = (body: string) => fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch((err: unknown) => {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new Error(`AI request timed out after ${TIMEOUT_MS / 1000} s. Please try again.`)
    }
    throw err
  })

  // Free-tier per-minute limits can throw a transient 429; retry a couple times.
  let res!: Response
  let sentReasoningFormat = isReasoning
  for (let attempt = 0; attempt < 3; attempt++) {
    res = await post(buildBody(sentReasoningFormat))
    // Self-heal if our reasoning-model guess was wrong for this model id.
    if (res.status === 400 && (sentReasoningFormat || sendEffort)) {
      const peek = await res.clone().text().catch(() => '')
      const dropFormat = sentReasoningFormat && /reasoning_format/i.test(peek)
      const dropEffort = sendEffort && /reasoning_effort/i.test(peek)
      if (dropFormat || dropEffort) {
        if (dropFormat) sentReasoningFormat = false
        if (dropEffort) sendEffort = false
        res = await post(buildBody(sentReasoningFormat))
      }
    }
    if (res.ok || res.status !== 429) break
    if (attempt < 2) await new Promise(r => setTimeout(r, 1500 * (attempt + 1)))
  }
  if (!res.ok) {
    // Surface Groq's real reason (quota exceeded, model not found, key invalid…)
    const detail = await res.text().catch(() => '')
    let msg = ''
    try {
      const parsed = JSON.parse(detail)
      msg = parsed?.error?.message || ''
      // Groq includes the raw model output that failed validation here when
      // response_format enforcement rejects a generation — useful for
      // diagnosing prompt/model issues, so surface a trimmed preview of it.
      const failedGen = parsed?.error?.failed_generation
      if (failedGen) msg += ` | model said: ${String(failedGen).slice(0, 200)}`
    } catch { /* not json */ }
    throw new Error(`AI request failed (${res.status})${msg ? `: ${msg}` : ''}.`)
  }
  const data = await res.json()
  const raw: string = data?.choices?.[0]?.message?.content || ''
  // Defense-in-depth: strip any chain-of-thought block that leaked through
  // despite reasoning_format: 'hidden'.
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '')
}
