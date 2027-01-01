//! A track's file, read by the decoder while it still downloads.

use std::io::{Error, Read, Seek, SeekFrom};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use symphonia::core::io::MediaSource;

/// shortcut: the whole file is kept in memory and read from its start, so a jump far ahead waits for
/// the download; ask the server for a range once that is too slow or too big.
#[derive(Default)]
pub struct Download {
    got: Mutex<Got>,
    more: Condvar,
}

#[derive(Default)]
struct Got {
    bytes: Vec<u8>,
    length: Option<u64>,
    /// It ended, well or not.
    end: Option<Result<(), String>>,
}

impl Download {
    fn lock(&self) -> MutexGuard<'_, Got> {
        self.got.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn change(&self, apply: impl FnOnce(&mut Got)) {
        apply(&mut self.lock());
        self.more.notify_all();
    }

    /// Ends by itself once nobody reads it any more.
    pub fn start(url: String, header: Option<(&'static str, String)>) -> Arc<Self> {
        let download = Arc::new(Self::default());
        let weak = Arc::downgrade(&download);
        std::thread::spawn(move || {
            let end = (|| {
                let mut request = crate::access::stream_http().get(&url);
                if let Some((name, value)) = header {
                    request = request.header(name, value);
                }
                let mut answer = request.call().map_err(|e| e.to_string())?;
                if !answer.status().is_success() {
                    return Err(format!("The server answered {}.", answer.status()));
                }
                let length = answer.body().content_length();
                let Some(download) = weak.upgrade() else {
                    return Ok(());
                };
                download.change(|g| g.length = length);
                drop(download);
                let mut body = answer.body_mut().as_reader();
                let mut part = vec![0; 128 * 1024];
                loop {
                    let n = body.read(&mut part).map_err(|e| e.to_string())?;
                    let Some(download) = weak.upgrade() else {
                        return Ok(());
                    };
                    if n == 0 {
                        return Ok(());
                    }
                    download.change(|g| g.bytes.extend_from_slice(&part[..n]));
                }
            })();
            if let Some(download) = weak.upgrade() {
                download.change(|g| g.end = Some(end));
            }
        });
        download
    }

    pub fn failure(&self) -> Option<String> {
        self.lock().end.clone()?.err()
    }

    #[cfg(test)]
    pub fn whole(bytes: Vec<u8>) -> Arc<Self> {
        let download = Self::default();
        download.change(|g| {
            g.length = Some(bytes.len() as u64);
            g.bytes = bytes;
            g.end = Some(Ok(()));
        });
        Arc::new(download)
    }
}

/// One decoder's place in a [`Download`]. `closed`: nobody wants it any more, so it stops waiting.
pub struct Reader {
    pub download: Arc<Download>,
    pub closed: Arc<AtomicBool>,
    pub at: u64,
}

impl Read for Reader {
    fn read(&mut self, to: &mut [u8]) -> std::io::Result<usize> {
        let mut got = self.download.lock();
        loop {
            if self.closed.load(Ordering::Relaxed) {
                return Err(Error::other("closed"));
            }
            if (self.at as usize) < got.bytes.len() {
                let from = &got.bytes[self.at as usize..];
                let n = from.len().min(to.len());
                to[..n].copy_from_slice(&from[..n]);
                self.at += n as u64;
                return Ok(n);
            }
            match &got.end {
                Some(Ok(())) => return Ok(0),
                Some(Err(e)) => return Err(Error::other(e.clone())),
                None => {}
            }
            got = self
                .download
                .more
                .wait_timeout(got, Duration::from_millis(200))
                .unwrap_or_else(PoisonError::into_inner)
                .0;
        }
    }
}

impl Seek for Reader {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        let at = match to {
            SeekFrom::Start(n) => Some(n),
            SeekFrom::Current(n) => self.at.checked_add_signed(n),
            SeekFrom::End(n) => self.byte_len().and_then(|len| len.checked_add_signed(n)),
        };
        self.at = at.ok_or_else(|| Error::other("no such place in the file"))?;
        Ok(self.at)
    }
}

impl MediaSource for Reader {
    fn is_seekable(&self) -> bool {
        true
    }

    fn byte_len(&self) -> Option<u64> {
        let got = self.download.lock();
        got.length
            .or_else(|| got.end.is_some().then_some(got.bytes.len() as u64))
    }
}
