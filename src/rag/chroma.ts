// The shared Chroma client. CHROMA_URL defaults to http://localhost:8000.

import { ChromaClient, type Collection } from 'chromadb'

const DEFAULT_COLLECTION = 'notes'

let client: ChromaClient | undefined

function getClient(): ChromaClient {
  if (!client) {
    const url = new URL(process.env.CHROMA_URL ?? 'http://localhost:8000')
    client = new ChromaClient({
      host: url.hostname,
      port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
      ssl: url.protocol === 'https:',
    })
  }
  return client
}

// embeddingFunction: null is explicit, not an oversight — we compute vectors
// ourselves via embed() in llm.ts. Left undefined, chromadb 3.x tries to
// resolve a default embedding function and can fail looking for a package
// we haven't installed.
export async function getCollection(name: string = DEFAULT_COLLECTION): Promise<Collection> {
  return getClient().getOrCreateCollection({ name, embeddingFunction: null })
}
