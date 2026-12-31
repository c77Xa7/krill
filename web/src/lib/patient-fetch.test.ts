import { afterEach, expect, it, vi } from 'vitest'
import { patientFetch } from './connection'

afterEach(() => vi.unstubAllGlobals())

it('puts a time limit on reading the library only', async () => {
  const fetched = vi.fn<typeof fetch>(() => Promise.resolve(new Response()))
  vi.stubGlobal('fetch', fetched)
  const limited = async (method: string, path: string) => {
    fetched.mockClear()
    await patientFetch(new Request(`http://krill.test${path}`, { method }))
    return !!fetched.mock.calls[0]?.[1]?.signal
  }
  expect(await limited('GET', '/api/albums')).toBe(true)
  expect(await limited('POST', '/api/tracks/query')).toBe(true)
  expect(await limited('POST', '/api/tracks/7/stream')).toBe(true) // only makes a link
  // A change may take its time, and must never be cut off and sent twice.
  expect(await limited('POST', '/api/tracks/batch')).toBe(false)
  expect(await limited('GET', '/api/jobs/1')).toBe(false)
})
