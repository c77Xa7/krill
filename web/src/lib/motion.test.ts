import { afterEach, describe, expect, it } from 'vitest'

import { applyMotion, motionStore, startMotion } from './motion'

describe('animations setting', () => {
  afterEach(() => motionStore.set(null))

  it('follows the system by default', () => {
    startMotion()
    expect(document.documentElement.dataset.motion).toBe('system')
  })

  it('puts the choice on <html> for index.css, and follows changes', () => {
    startMotion()
    motionStore.set('on')
    expect(document.documentElement.dataset.motion).toBe('on')
    motionStore.set('off')
    expect(document.documentElement.dataset.motion).toBe('off')
  })

  it('treats an unknown stored value as follow system', () => {
    applyMotion('sideways' as never)
    expect(document.documentElement.dataset.motion).toBe('system')
  })
})
