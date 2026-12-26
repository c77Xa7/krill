import type { Schemas } from '@krill/api-client'

import { ApiError, call } from '@/features/auth/api'
import { getClient } from '@/lib/connection'

export type Credential = Schemas['CredentialOut']
export type NewCredential = Schemas['NewCredential']
export type CredentialKind = Credential['kind']

const api = () => getClient()

export const listCredentials = () => call(api().GET('/api/subsonic/credentials'))
export const createCredential = (name: string, kind: CredentialKind) =>
  call(api().POST('/api/subsonic/credentials', { body: { name, kind } }))
export async function revokeCredential(id: number) {
  // 204 has no body, so `call` would report it as a failure.
  const res = await api().DELETE('/api/subsonic/credentials/{credential_id}', {
    params: { path: { credential_id: id } },
  })
  if (!res.response.ok) throw new ApiError(`Request failed (${res.response.status}).`, res.response.status)
}
