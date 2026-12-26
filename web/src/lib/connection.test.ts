import { isInsecure, normaliseServerUrl, parseAccessKey } from './connection'

describe('normaliseServerUrl', () => {
  it('defaults bare hosts to https and keeps only the origin', () => {
    expect(normaliseServerUrl('  krill.tail.ts.net/library/ ')).toBe('https://krill.tail.ts.net')
  })
  it('keeps an explicit http scheme and port', () => {
    expect(normaliseServerUrl('http://192.168.1.10:4747')).toBe('http://192.168.1.10:4747')
  })
  it('rejects empty and non-web addresses', () => {
    expect(() => normaliseServerUrl('')).toThrow()
    expect(() => normaliseServerUrl('ftp://x')).toThrow()
  })
  it('flags http as insecure', () => {
    expect(isInsecure('http://x')).toBe(true)
    expect(isInsecure('https://x')).toBe(false)
  })
})

describe('parseAccessKey', () => {
  it('takes the values with or without the header names Cloudflare shows', () => {
    const key = { id: 'abc.access', secret: 's3cret' }
    expect(parseAccessKey(' abc.access ', 's3cret\n')).toEqual(key)
    expect(parseAccessKey('CF-Access-Client-Id: abc.access', 'CF-Access-Client-Secret: s3cret')).toEqual(key)
  })
  it('is null when both are empty and refuses half a key', () => {
    expect(parseAccessKey('', ' ')).toBeNull()
    expect(() => parseAccessKey('abc.access', '')).toThrow('both')
  })
})
