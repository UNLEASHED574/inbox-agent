// Shared by the agent smoke tests. `--model <id>` picks the model; without it
// the provider's own default applies (chat() reads LLM_PROVIDER and the
// matching *_MODEL variable), so the same command works on Ollama, Groq and
// Gemini by changing LLM_PROVIDER.
export function modelFromArgs(args: string[] = process.argv.slice(2)): string | undefined {
  const i = args.indexOf('--model')
  return i >= 0 ? args[i + 1] : undefined
}

export function modelLabel(model: string | undefined): string {
  return `${process.env.LLM_PROVIDER ?? 'ollama'}:${model ?? 'provider default'}`
}
