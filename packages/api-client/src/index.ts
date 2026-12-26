// Thin wrapper over the generated schema. Regenerate schema.ts with `pnpm generate:api`;
// never edit schema.ts or openapi.json by hand.
import createFetchClient from 'openapi-fetch'
import type { paths, components } from './schema'

export type { paths, components }
export type Schemas = components['schemas']

export interface ClientOptions {
  /** Server origin, e.g. https://krill.tailnet.ts.net. Empty string means same origin. */
  baseUrl: string
  /** Returns the current bearer token, if signed in. */
  getToken?: () => string | null
  /** Extra headers for every request, for a proxy in front of the server. */
  getHeaders?: () => Record<string, string>
  /** Sends the requests; the browser's fetch when left out. */
  fetch?: (request: Request) => Promise<Response>
}

export function createKrillClient({ baseUrl, getToken, getHeaders, fetch }: ClientOptions) {
  const client = createFetchClient<paths>({ baseUrl, fetch })
  client.use({
    onRequest({ request }) {
      const token = getToken?.()
      if (token) request.headers.set('Authorization', `Bearer ${token}`)
      for (const [name, value] of Object.entries(getHeaders?.() ?? {})) request.headers.set(name, value)
      return request
    },
  })
  return client
}

export type KrillClient = ReturnType<typeof createKrillClient>
