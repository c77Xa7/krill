// The made-up catalogue Krill plays in the website's shots. Every artist, title and label is invented and
// every cover is drawn by covers.html, so nothing here belongs to anyone.
// [artist, album, year, genre, label, cover style, palette, format, tracks]
const A = `
Halden Vey|Northern Relay|2024|Techno|Ferrite Works|relief|ink,#e9e4d8,#c9502e|flac|Carrier Dawn;Relay One;Magnetic North;Slow Voltage;Pylon;Last Mast
Halden Vey|Substation|2021|Techno|Ferrite Works|bars|#0d1b2a,#f2c14e,#e4572e|flac|Hum;Transformer Yard;Night Load;Earth Return;Switchgear
Ostra Fold|Glass Weather|2025|Ambient|Quiet Machines|marble|#0b3c49,#7fd1c7,#f4efe6|flac|Condensation;Glass Weather;Pressure Drop;Low Cloud;Thaw
Ostra Fold|Tidal Rooms|2022|Ambient|Quiet Machines|slab|#19172c,#f0b7a4,#6d2e46|flac|Room for Water;Undertow;Salt Line;Moon Pull;Ebb
Mirrel Tane|Soft Engines|2023|House|Parlour Cuts|stack|#ff5a36,#1b1b1e,#f6e7cb|mp3|Soft Engines;Hold the Rail;Velvet Clutch;Sunday Gears;Idle
Mirrel Tane|Paper Lanterns|2020|House|Parlour Cuts|scrawl|#ffb000,#e4003a,#2a0a3d|mp3|Paper Lanterns;Courtyard;Warm Exit;Late Bus
Kasimir Low|Dub for Empty Halls|2024|Dub|Undercroft Tapes|rings|#1f3d2b,#f3d34a,#e8e2cf|flac|Empty Hall;Version Door;Stone Echo;Undercroft Dub;Long Corridor
Kasimir Low|Rust and Delay|2019|Dub|Undercroft Tapes|xerox|#f7e9d7,#231714,#d1401f|mp3|Rust;Delay Line;Iron Bass;Corrosion;Tin Roof
Velda Quist|Eleven Small Orbits|2025|IDM|Joiner’s Mark|flow|#101026,#ff6f91,#ffd166|flac|Perigee;Libration;Small Orbit;Tilt;Resonant Moon;Apogee
Velda Quist|Counterweights|2022|IDM|Joiner’s Mark|sheet|#e0a458,#1a1b26,#fffdf7|flac|Counterweight;Pivot;Fulcrum;Balance Spring;Escapement
The Lantern Index|Harbour Songs|2021|Jazz|Bluewharf|stamp|#d9c7a3,#12355b,#b23a2e|flac|Harbour Song;Slack Water;Ropework;Fog Signal;Third Watch
The Lantern Index|Rooms with Brass|2018|Jazz|Bluewharf|swiss|#d99c2b,#16302b,#f4ead5|mp3|Brass Room;Ninety;Walk It Home;Slow Lamp
Nadir Bloom|Petrichor|2024|Downtempo|Quiet Machines|xerox|#a7c957,#17301c,#f2e8cf|flac|First Drops;Petrichor;Fern Light;Clay;Green Hour
Nadir Bloom|Overgrown|2020|Downtempo|Quiet Machines|dither|#264653,#e9c46a,#e76f51|mp3|Overgrown;Moss Clock;Trellis;Seedbank
Brisk Hollander|Hard Shoulder|2023|Drum & Bass|Sodium Row|glitch|#0c0c0f,#ff3d00,#f5f5f0|mp3|Hard Shoulder;Cat's Eyes;Sodium Light;Slip Road;Contraflow
Brisk Hollander|Night Bus Physics|2025|Drum & Bass|Sodium Row|wave|#e8ff3c,#111111,#111111|flac|Night Bus;Top Deck;Centrifugal;Last Stop;Drift Angle
Isolde Mar|Études for Tape|2022|Modern Classical|Felt & Wire|relief|#efe6dd,#b08968,#3a2e27|flac|Étude in Hiss;Étude for Two Reels;Splice;Leader Tape;Étude at Half Speed
Isolde Mar|A Quiet Inventory|2019|Modern Classical|Felt & Wire|sheet|#e8e4dc,#2f3a34,#8a9a8b|flac|Inventory;The Drawer;Four Keys;Candle Ends;Folded Letters
Teo Marchetti Trio|Via Aperta|2023|Jazz|Bluewharf|stack|#f4a6a0,#1d4e89,#f7f0e0|flac|Via Aperta;Tre Passi;Mezzogiorno;Portico;Ultima Corsa
Tarn Ellory|Long Exposure|2024|Post-Rock|Dunmere Signal|eclipse|#14242e,#5b7f95,#f1f7fa|flac|Shutter;Long Exposure;Star Trail;Grain;Developer
Tarn Ellory|All the Weather We Had|2020|Post-Rock|Dunmere Signal|redact|#ef8354,#2b2d42,#f2efe9|mp3|All the Weather;Barometer;Front;Clearing
Merrin Dask|Voltage Garden|2025|Electro|Ferrite Works|flow|#07212b,#00e5a0,#f5f5f0|flac|Voltage Garden;Coil;Static Bloom;Ground Loop;Photocell
Merrin Dask|Relay Logic|2021|Electro|Ferrite Works|dither|#0266fc,#f5f5f0,#0a0a12|mp3|If Then;Relay Logic;Latch;Reset;Ladder Diagram
Anouk Ferro|Salt and Neon|2024|Synthpop|Polar Disc|glitch|#22123d,#ff2e88,#ffcf56|mp3|Salt and Neon;Arcade Heart;Polaroid;Pier Lights;Afterglow
Anouk Ferro|Telephone Weather|2022|Synthpop|Polar Disc|redact|#f7b2c4,#3d1140,#ff2e6d|mp3|Telephone Weather;Dial Tone;Missed You Twice;Area Code
Gethin Sorrel|Hill Radio|2021|Folk|Dunmere Signal|dither|#e5dcc3,#273b26,#6a994e|flac|Hill Radio;Wool and Wire;Cairn;The Long Gate;Valley Signal
Lumen Ostrey|Dimmer|2023|Ambient|Quiet Machines|eclipse|#1a1423,#b75d69,#ffe9dc|flac|Dimmer;Filament;Two Watts;Afterimage;Dark Adaptation
Lumen Ostrey|Lamp Studies|2025|Ambient|Quiet Machines|blob|#f28f3b,#ffe1a8,#7a1e1e|flac|Study in Amber;Study in White;Study with Moth;Study, Unlit
Orsk Vellane|Peat|2022|Techno|Undercroft Tapes|marble|#1b120c,#7f5539,#e6ccb2|flac|Peat;Cutaway;Black Water;Stack;Ember
Yuna Castell|Private Skies|2024|House|Parlour Cuts|blob|#3a86ff,#ffd6e0,#ffffff|mp3|Private Skies;Balcony;Eleven PM;Sugar Glass;Come Down Slowly
Yuna Castell|Second Summer|2021|House|Parlour Cuts|scrawl|#f9c80e,#ea3546,#1a1a1a|mp3|Second Summer;Citrus;Open Window;Long Light
Orrin Dace|Machine Hymnal|2020|Techno|Ferrite Works|wave|#f4f1ea,#111111,#d62828|flac|Hymn 1;Hymn 7;Psalm for Motors;Choir of Fans;Amen Break Room
Tessellate Choir|Vaults|2023|Modern Classical|Felt & Wire|bars|#4a1942,#f2d0a4,#c9184a|flac|Vaults;Nave;Clerestory;Undercroft;Recessional
Ivo Sandrake|Joinery|2024|IDM|Joiner’s Mark|stamp|#8f7a5c,#e8d9b8,#1d1d1f|flac|Mortise;Tenon;Joinery;Kerf;Sandpaper;Finish
Marlowe Quay|Slack Tide|2019|Dub|Undercroft Tapes|moire|#1f3a3d,#f2cc8f,#81b29a|mp3|Slack Tide;Buoy;Mudflat Dub;Estuary
Fen & Harrow|Winter Accounts|2022|Folk|Dunmere Signal|stamp|#e8edf0,#26323a,#26323a|flac|Winter Accounts;Frost Ledger;Barn Owl;Spent Matches;Candlemas
Juno Arkwright|Chrome Pastoral|2025|Electro|Polar Disc|slab|#c3f73a,#e9ffd0,#20262c|flac|Chrome Pastoral;Mercury Field;Hedgerow Data;Silver Birch;Reaper
Nine Offcuts|Offcuts Vol. 1|2023|Electronic|Joiner’s Mark|swiss|#7b2cff,#ffe600,#f5f5f0|mp3|Offcut A;Offcut B;Offcut C;Offcut D;Offcut E
Rosalind Vane|Blue Hour Ledger|2023|Jazz|Bluewharf|moire|#0a2463,#fb3640,#fffaff|flac|Blue Hour;Ledger;Kind of Late;Corner Table;Last Orders
Atlas of Moths|Phototaxis|2024|Post-Rock|Dunmere Signal|flow|#efe9dc,#3b2c35,#c8553d|flac|Phototaxis;Porch Light;Dust Wings;Chrysalis;Toward the Lamp
Kestrel Ohm|Unity Gain|2022|Techno|Ferrite Works|stack|#ff5f1f,#0f0f10,#fff3ea|flac|Unity Gain;Headroom;Noise Floor;Makeup;Ceiling
Wren Saito|Notes on Rain|2025|Modern Classical|Felt & Wire|wave|#cfe0e8,#26547c,#26547c|flac|Notes on Rain;Gutter Song;Umbrella;Petrol Rainbow;Puddle Study
`
export const albums = A.trim().split('\n').map((l, i) => {
  const [artist, album, year, genre, label, style, pal, fmt, tracks] = l.split('|')
  return { i, artist, album, year, genre, label, style, pal: pal.split(',').map((c) => (c === 'ink' ? '#10151a' : c)), fmt, tracks: tracks.split(';') }
})
if (process.argv[2] === '--json') console.log(JSON.stringify(albums))
