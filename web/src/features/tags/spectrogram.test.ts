import { axisTicks } from './spectrogram'

const levels = (rate: number, height = 360) =>
  axisTicks(rate, height).map((t) => t.label + (t.level ? ` (${t.level})` : ''))

describe('axisTicks', () => {
  it('names the bitrate each cut-off points to', () => {
    expect(levels(44100)).toEqual([
      '22.1 kHz (FLAC)',
      '20.1 kHz (320 kbps)',
      '19.4 kHz (256 kbps)',
      '18.7 kHz (192 kbps)',
      '17.3 kHz (160 kbps)',
      '16.5 kHz (128 kbps)',
      '15.2 kHz (96 kbps)',
      '10 kHz',
      '5 kHz',
      '0 kHz',
    ])
  })
  it('drops the lesser levels where labels would touch, and what the file cannot hold', () => {
    expect(levels(96000)).toContain('20.1 kHz (320 kbps)')
    expect(levels(96000)).not.toContain('19.4 kHz (256 kbps)')
    expect(levels(22050)).toEqual(['11 kHz', '10 kHz', '5 kHz', '0 kHz'])
  })
})
