// Kept apart from llm.ts so loop.ts can recognise it with instanceof even when
// a test replaces llm.js with a mock.
export class MalformedToolCallError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MalformedToolCallError'
  }
}

// A provider's safety classifier declined the request. Separate from other
// failures so evals can count refusals apart from wrong answers.
export class ModelRefusalError extends Error {
  readonly category: string | null

  constructor(message: string, category: string | null) {
    super(message)
    this.name = 'ModelRefusalError'
    this.category = category
  }
}
