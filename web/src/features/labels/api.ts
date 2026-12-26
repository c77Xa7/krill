import type { Schemas } from '@krill/api-client'

import { call } from '@/features/auth/api'
import { getClient } from '@/lib/connection'

const api = () => getClient()

export type Label = Schemas['LabelOut']

export const listLabels = () => call(api().GET('/api/labels'))
