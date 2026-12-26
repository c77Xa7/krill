# Krill M14: Equalizer (nice-to-have) — Task List

Goal: a 10-band graphic equalizer in the web, Windows and Android players (including Android Auto). See DESIGN.md section 4.

Prerequisites: M13 complete.

## T14.1 Model and storage
- Bands 31, 62, 125, 250, 500 Hz, 1, 2, 4, 8, 16 kHz; ±12 dB; preamp.
- Built-in presets (Flat, Bass Boost, Treble Boost, Vocal, Rock, Pop, Jazz, Classical, Dance) and user presets stored on the server.
- Active preset chosen per device and stored on the device.

**Acceptance:** Presets sync across devices; active preset stays per device.

## T14.2 Web engine
- Biquad filter chain (shelves at the ends, peaking filters between); automatic preamp to prevent clipping.

**Acceptance:** Frequency response unit tests within tolerance.

## T14.3 Android engine
- Media3 audio processor applying the same curve, so it works in Android Auto.

**Acceptance:** Same presets sound equivalent on web and Android (response tests on the processor).

## T14.4 UI
- Equalizer overlay on the context panel (desktop) and a sheet on Android, with chunky outlined sliders per DESIGN.md.

**Acceptance:** Owner approves the look and feel.
