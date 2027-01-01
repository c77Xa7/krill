//! WASAPI in exclusive mode: the device plays Krill's samples and nobody else's, at the track's own
//! rate, past Windows' mixer. Event-driven, as Microsoft's "Exclusive-Mode Streams" has it.

use windows::core::{Error, HRESULT, HSTRING, PCWSTR};
use windows::Win32::Devices::FunctionDiscovery::PKEY_Device_FriendlyName;
use windows::Win32::Foundation::{CloseHandle, HANDLE, S_OK, WAIT_OBJECT_0};
use windows::Win32::Media::Audio::{
    eMultimedia, eRender, IAudioClient, IAudioRenderClient, IMMDevice, IMMDeviceEnumerator,
    MMDeviceEnumerator, AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED, AUDCLNT_E_DEVICE_IN_USE,
    AUDCLNT_E_EXCLUSIVE_MODE_NOT_ALLOWED, AUDCLNT_SHAREMODE_EXCLUSIVE,
    AUDCLNT_STREAMFLAGS_EVENTCALLBACK, DEVICE_STATE_ACTIVE, WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
    WAVEFORMATEXTENSIBLE_0,
};
use windows::Win32::Media::KernelStreaming::{KSDATAFORMAT_SUBTYPE_PCM, WAVE_FORMAT_EXTENSIBLE};
use windows::Win32::System::Com::StructuredStorage::PropVariantClear;
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED, STGM_READ,
};
use windows::Win32::System::Threading::{
    AvSetMmThreadCharacteristicsW, CreateEventW, WaitForSingleObject,
};

use super::decode::Format;
use super::engine::Device;
use super::Name;

/// How a sample lies in memory: in `size` bits, of which the upper `bits` count.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Layout {
    size: u16,
    bits: u16,
}

/// Widest first: a wider sample holds a narrower one exactly. Nothing narrower than the track.
fn layouts(bits: u16) -> impl Iterator<Item = Layout> {
    [(32, 32), (32, 24), (24, 24), (16, 16)]
        .into_iter()
        .map(|(size, bits)| Layout { size, bits })
        .filter(move |l| l.bits >= bits.min(24))
}

fn speakers(channels: u16) -> u32 {
    match channels {
        1 => 0x4,
        2 => 0x3,
        6 => 0x3f,
        8 => 0x63f,
        n => (1 << n) - 1,
    }
}

fn wave(rate: u32, channels: u16, layout: Layout) -> WAVEFORMATEXTENSIBLE {
    let frame = channels * layout.size / 8;
    WAVEFORMATEXTENSIBLE {
        Format: WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_EXTENSIBLE as u16,
            nChannels: channels,
            nSamplesPerSec: rate,
            nAvgBytesPerSec: rate * u32::from(frame),
            nBlockAlign: frame,
            wBitsPerSample: layout.size,
            cbSize: (size_of::<WAVEFORMATEXTENSIBLE>() - size_of::<WAVEFORMATEX>()) as u16,
        },
        Samples: WAVEFORMATEXTENSIBLE_0 {
            wValidBitsPerSample: layout.bits,
        },
        dwChannelMask: speakers(channels),
        SubFormat: KSDATAFORMAT_SUBTYPE_PCM,
    }
}

/// Samples as the device wants them. `double`: a mono track for a device that only takes two channels.
fn lay(samples: &[i32], layout: Layout, double: bool, out: &mut [u8]) {
    let size = usize::from(layout.size / 8);
    let twice = if double { 2 } else { 1 };
    let places = out.chunks_exact_mut(size);
    let samples = samples.iter().flat_map(|s| std::iter::repeat_n(s, twice));
    for (to, sample) in places.zip(samples) {
        to.copy_from_slice(&sample.to_le_bytes()[4 - size..]);
    }
}

/// COM for this thread. Every thread that calls in here needs it; again is harmless.
fn com() {
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
}

fn enumerator() -> windows::core::Result<IMMDeviceEnumerator> {
    com();
    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }
}

fn id(device: &IMMDevice) -> windows::core::Result<String> {
    unsafe {
        let raw = device.GetId()?;
        let id = raw.to_string();
        CoTaskMemFree(Some(raw.0.cast()));
        Ok(id?)
    }
}

fn name(device: &IMMDevice) -> windows::core::Result<String> {
    unsafe {
        let mut value = device
            .OpenPropertyStore(STGM_READ)?
            .GetValue(&PKEY_Device_FriendlyName)?;
        let text = value.Anonymous.Anonymous.Anonymous.pwszVal;
        let name = if text.is_null() {
            Ok(String::new())
        } else {
            text.to_string()
        };
        let _ = PropVariantClear(&mut value);
        Ok(name?)
    }
}

/// The outputs that are there.
pub fn devices() -> Result<Vec<Name>, String> {
    let list = || unsafe {
        let all = enumerator()?.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
        (0..all.GetCount()?)
            .map(|i| {
                let device = all.Item(i)?;
                Ok(Name {
                    id: id(&device)?,
                    name: name(&device)?,
                })
            })
            .collect::<windows::core::Result<Vec<_>>>()
    };
    list().map_err(|e| e.message())
}

pub struct Exclusive {
    client: IAudioClient,
    render: IAudioRenderClient,
    event: Event,
    frames: u32,
    layout: Layout,
    channels: u16,
    double: bool,
    started: bool,
    name: String,
}

struct Event(HANDLE);

impl Drop for Event {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.0) };
    }
}

fn why(e: &Error, name: &str) -> String {
    match e.code() {
        AUDCLNT_E_DEVICE_IN_USE => format!("Another program has {name} to itself."),
        AUDCLNT_E_EXCLUSIVE_MODE_NOT_ALLOWED => format!(
            "Windows doesn’t let programs take {name} for themselves. Allow it in the device’s properties, under Advanced."
        ),
        _ => format!("{name} didn’t open: {}", e.message()),
    }
}

pub fn open(wish: Option<&str>, format: Format) -> Result<Box<dyn Device>, String> {
    let all = enumerator().map_err(|e| e.message())?;
    let device = match wish {
        Some(id) => unsafe { all.GetDevice(&HSTRING::from(id)) }
            .map_err(|_| "The chosen output isn’t connected.")?,
        None => unsafe { all.GetDefaultAudioEndpoint(eRender, eMultimedia) }
            .map_err(|_| "Windows has no output.")?,
    };
    let name = name(&device).unwrap_or_else(|_| "The output".into());
    let client: IAudioClient =
        unsafe { device.Activate(CLSCTX_ALL, None) }.map_err(|e| why(&e, &name))?;
    let takes = |channels: u16, layout: Layout| {
        let wave = wave(format.rate, channels, layout);
        unsafe { client.IsFormatSupported(AUDCLNT_SHAREMODE_EXCLUSIVE, &wave.Format, None) }
    };
    let mut ways = vec![format.channels];
    if format.channels == 1 {
        ways.push(2);
    }
    let mut refused = HRESULT(0);
    let found = ways
        .iter()
        .flat_map(|&c| layouts(format.bits).map(move |l| (c, l)))
        .find(|&(c, l)| {
            let answer = takes(c, l);
            if answer != S_OK {
                refused = answer;
            }
            answer == S_OK
        });
    let Some((channels, layout)) = found else {
        if [
            AUDCLNT_E_DEVICE_IN_USE,
            AUDCLNT_E_EXCLUSIVE_MODE_NOT_ALLOWED,
        ]
        .contains(&refused)
        {
            return Err(why(&Error::from_hresult(refused), &name));
        }
        let Format { rate, bits, .. } = format;
        let rate = f64::from(rate) / 1000.0;
        return Err(format!("{name} doesn’t take {rate} kHz with {bits} bits."));
    };
    let wave = wave(format.rate, channels, layout);
    start(&device, client, &wave)
        .map(|(client, render, event, frames)| {
            unsafe {
                // Windows runs this thread before others, so that the sound does not stutter.
                let mut task = 0;
                let _ = AvSetMmThreadCharacteristicsW(windows::core::w!("Pro Audio"), &mut task);
            }
            Box::new(Exclusive {
                client,
                render,
                event,
                frames,
                layout,
                channels,
                double: channels != format.channels,
                started: false,
                name: name.clone(),
            }) as Box<dyn Device>
        })
        .map_err(|e| why(&e, &name))
}

type Started = (IAudioClient, IAudioRenderClient, Event, u32);

fn start(
    device: &IMMDevice,
    mut client: IAudioClient,
    wave: &WAVEFORMATEXTENSIBLE,
) -> windows::core::Result<Started> {
    unsafe {
        let mut period = 0;
        client.GetDevicePeriod(Some(&mut period), None)?;
        let init = |client: &IAudioClient, period: i64| {
            client.Initialize(
                AUDCLNT_SHAREMODE_EXCLUSIVE,
                AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                period,
                period,
                &wave.Format,
                None,
            )
        };
        if let Err(e) = init(&client, period) {
            if e.code() != AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED {
                return Err(e);
            }
            // The device says which length suits it, and wants a new client for it.
            let frames = f64::from(client.GetBufferSize()?);
            let rate = f64::from(wave.Format.nSamplesPerSec);
            client = device.Activate(CLSCTX_ALL, None)?;
            init(&client, (frames * 10_000_000.0 / rate).round() as i64)?;
        }
        let event = Event(CreateEventW(None, false, false, PCWSTR::null())?);
        client.SetEventHandle(event.0)?;
        let render = client.GetService()?;
        let frames = client.GetBufferSize()?;
        Ok((client, render, event, frames))
    }
}

impl Device for Exclusive {
    fn wanted(&mut self) -> Result<usize, String> {
        if self.started && unsafe { WaitForSingleObject(self.event.0, 2000) } != WAIT_OBJECT_0 {
            return Err(format!("{} stopped.", self.name));
        }
        Ok(self.frames as usize)
    }

    fn write(&mut self, samples: &[i32]) -> Result<(), String> {
        let size = usize::from(self.layout.size / 8) * usize::from(self.channels);
        let put = || unsafe {
            let to = self.render.GetBuffer(self.frames)?;
            let out = std::slice::from_raw_parts_mut(to, self.frames as usize * size);
            lay(samples, self.layout, self.double, out);
            self.render.ReleaseBuffer(self.frames, 0)?;
            if !self.started {
                self.client.Start()?;
            }
            Ok::<_, Error>(())
        };
        put().map_err(|e| format!("{} stopped: {}", self.name, e.message()))?;
        self.started = true;
        Ok(())
    }

    fn name(&self) -> String {
        self.name.clone()
    }

    fn bits(&self) -> u16 {
        self.layout.bits
    }
}

impl Drop for Exclusive {
    fn drop(&mut self) {
        let _ = unsafe { self.client.Stop() };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tries_the_widest_first_and_never_too_narrow() {
        let bits = |b| layouts(b).map(|l| (l.size, l.bits)).collect::<Vec<_>>();
        assert_eq!(bits(16), [(32, 32), (32, 24), (24, 24), (16, 16)]);
        assert_eq!(bits(24), [(32, 32), (32, 24), (24, 24)]);
        assert_eq!(bits(32), bits(24)); // a float or 32-bit file: as good as devices get
    }

    #[test]
    fn lays_samples_out_exactly() {
        let samples = [0x1234_5600, -0x1234_5600];
        let as_bytes = |size, bits, double| {
            let layout = Layout { size, bits };
            let n = 2 * usize::from(size / 8) * if double { 2 } else { 1 };
            let mut out = vec![0; n];
            lay(&samples, layout, double, &mut out);
            out
        };
        assert_eq!(
            as_bytes(32, 24, false),
            [0x00, 0x56, 0x34, 0x12, 0x00, 0xaa, 0xcb, 0xed]
        );
        assert_eq!(
            as_bytes(24, 24, false),
            [0x56, 0x34, 0x12, 0xaa, 0xcb, 0xed]
        );
        assert_eq!(
            as_bytes(24, 24, true),
            [0x56, 0x34, 0x12, 0x56, 0x34, 0x12, 0xaa, 0xcb, 0xed, 0xaa, 0xcb, 0xed]
        );
        assert_eq!(as_bytes(16, 16, false), [0x34, 0x12, 0xcb, 0xed]);
    }

    #[test]
    fn describes_a_format_as_windows_wants_it() {
        let layout = Layout { size: 32, bits: 24 };
        let w = wave(96_000, 2, layout);
        let (tag, align, rate, size) = (
            w.Format.wFormatTag,
            w.Format.nBlockAlign,
            w.Format.nAvgBytesPerSec,
            w.Format.cbSize,
        );
        assert_eq!((tag, align, rate, size), (0xfffe, 8, 768_000, 22));
        let mask = w.dwChannelMask;
        assert_eq!((unsafe { w.Samples.wValidBitsPerSample }, mask), (24, 3));
    }
}
