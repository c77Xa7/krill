/// <reference types="node" />
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  BUILT_IN_PRESETS,
  EQ_BANDS,
  autoPreamp,
  cleanPresets,
  cleanSettings,
  defaultEq,
  engineCurve,
  peakDb,
  responseDb,
} from './eq'

const FS = 44100
const band = (i: number, db: number) => EQ_BANDS.map((_, j) => (j === i ? db : 0))

describe('equalizer response (T14.2)', () => {
  it('is flat at 0 dB with every band at 0', () => {
    for (const f of [20, 100, 1000, 10000, 20000]) expect(responseDb(band(0, 0), f, FS)).toBe(0)
  })

  it('peaks exactly at a peaking band and leaves two octaves away nearly alone', () => {
    for (let i = 1; i < EQ_BANDS.length - 1; i++) {
      for (const db of [12, -12, 6]) {
        const g = band(i, db)
        expect(responseDb(g, EQ_BANDS[i], FS)).toBeCloseTo(db, 6)
        // one octave away the bell is at about half its height (one-octave bandwidth)
        expect(Math.abs(responseDb(g, EQ_BANDS[i] * 2, FS))).toBeLessThan(Math.abs(db) * 0.6)
        if (i > 1) expect(Math.abs(responseDb(g, EQ_BANDS[i] / 4, FS))).toBeLessThan(1)
      }
    }
  })

  it('shelves the ends: full gain beyond the band, half at the band, none far inside', () => {
    const low = band(0, 12)
    expect(responseDb(low, 5, FS)).toBeCloseTo(12, 0)
    expect(responseDb(low, 31, FS)).toBeCloseTo(6, 0)
    expect(Math.abs(responseDb(low, 500, FS))).toBeLessThan(0.2)
    const high = band(9, -12)
    expect(responseDb(high, 21000, FS)).toBeGreaterThan(-12.5)
    expect(responseDb(high, 21000, FS)).toBeLessThan(-10.5)
    expect(responseDb(high, 16000, FS)).toBeCloseTo(-6, 0)
    expect(Math.abs(responseDb(high, 1000, FS))).toBeLessThan(0.2)
  })

  it('lowers the preamp so the curve never goes above 0 dB', () => {
    const rock = BUILT_IN_PRESETS[4] // Rock
    const pre = autoPreamp(rock)
    expect(pre).toBeLessThan(-4)
    for (let f = 20; f <= 20000; f *= 1.05) expect(pre + responseDb(rock.gains, f, 48000)).toBeLessThan(0.01)
    // a positive preamp only makes up for cuts, never past 0 dB
    expect(autoPreamp({ preamp: 6, gains: band(3, 0) })).toBe(0)
    const cuts = { preamp: 6, gains: EQ_BANDS.map(() => -4) }
    expect(autoPreamp(cuts)).toBeCloseTo(-peakDb(cuts.gains), 9)
    expect(autoPreamp(cuts)).toBeGreaterThan(1)
    expect(autoPreamp({ preamp: -3, gains: band(3, 0) })).toBe(-3)
    expect(engineCurve(defaultEq)).toBeNull()
  })
})

describe('equalizer settings', () => {
  it('cleans what comes from storage or the server', () => {
    expect(cleanSettings(null)).toEqual(defaultEq)
    expect(cleanSettings({ enabled: true, preset: 'x', preamp: 0, gains: [1, 2] })).toEqual(defaultEq)
    const s = cleanSettings({ enabled: true, preset: null, preamp: -30, gains: band(2, 40) })
    expect(s).toEqual({ enabled: true, preset: null, preamp: -12, gains: band(2, 12) })
    expect(
      cleanPresets([
        { name: ' Car ', preamp: 0, gains: band(1, 3) },
        { name: 'rock', preamp: 0, gains: band(1, 3) }, // a built-in name
        { name: 'Bad', preamp: 0, gains: band(1, Number.NaN) },
        'nonsense',
      ]),
    ).toEqual([{ name: 'Car', preamp: 0, gains: band(1, 3) }])
  })
})

// The Android processor (Equalizer.kt) is tested against these numbers, so both engines play the
// same curve (T14.3). WRITE_EQ_REFERENCE=1 pnpm test rewrites the file after a deliberate change.
const REFERENCE = resolve(
  __dirname,
  '../../../../apps/android/android/app/src/test/resources/eq-reference.json',
)
const PROBE_FREQS = [
  20, 31, 44, 62, 88, 125, 177, 250, 354, 500, 707, 1000, 1414, 2000, 2828, 4000, 5657, 8000, 11314, 16000,
  20000,
]

function reference() {
  const round = (v: number) => Math.round(v * 10000) / 10000 + 0 // no -0 in JSON
  return {
    sampleRate: FS,
    bands: [...EQ_BANDS],
    presets: [
      ...BUILT_IN_PRESETS,
      { name: 'Extremes', preamp: 0, gains: [12, -12, 12, -12, 12, -12, 12, -12, 12, -12] },
    ].map((p) => ({
      name: p.name,
      preamp: round(autoPreamp(p)),
      gains: p.gains,
      response: PROBE_FREQS.map((f) => [f, round(responseDb(p.gains, f, FS))]),
    })),
  }
}

// Only where the Android app's own repository is checked out at apps/android
describe.skipIf(!existsSync(REFERENCE))('Android reference curve', () => {
  it('matches the web curve', () => {
    const want = reference()
    if (process.env.WRITE_EQ_REFERENCE) writeFileSync(REFERENCE, JSON.stringify(want, null, 1) + '\n')
    expect(JSON.parse(readFileSync(REFERENCE, 'utf-8'))).toEqual(want)
  })
})
