//! Media keys and Windows' media controls while this player plays. The web view offers them only for
//! sound of its own.

use tauri::{AppHandle, Manager};
use windows::core::{factory, Ref, HSTRING};
use windows::Foundation::TypedEventHandler;
use windows::Media::{
    MediaPlaybackStatus, MediaPlaybackType, SystemMediaTransportControls,
    SystemMediaTransportControlsButton as Button,
    SystemMediaTransportControlsButtonPressedEventArgs as Pressed,
};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::WinRT::ISystemMediaTransportControlsInterop;

use super::engine::{Event, Status};
use super::{tell, Song};

pub struct Keys(SystemMediaTransportControls);

impl Keys {
    pub fn new(app: &AppHandle) -> Option<Self> {
        let window = app.get_webview_window(crate::MAIN)?.hwnd().ok()?;
        Self::on(app, HWND(window.0)).ok()
    }

    fn on(app: &AppHandle, window: HWND) -> windows::core::Result<Self> {
        let interop =
            factory::<SystemMediaTransportControls, ISystemMediaTransportControlsInterop>()?;
        let controls: SystemMediaTransportControls = unsafe { interop.GetForWindow(window)? };
        controls.SetIsPlayEnabled(true)?;
        controls.SetIsPauseEnabled(true)?;
        controls.SetIsNextEnabled(true)?;
        controls.SetIsPreviousEnabled(true)?;
        let app = app.clone();
        controls.ButtonPressed(&TypedEventHandler::new(
            move |_, pressed: Ref<'_, Pressed>| {
                let action = match pressed.ok()?.Button()? {
                    Button::Play => "play",
                    Button::Pause => "pause",
                    Button::Next => "next",
                    Button::Previous => "previous",
                    _ => return Ok(()),
                };
                tell(&app, Event::Key { action });
                Ok(())
            },
        ))?;
        Ok(Self(controls))
    }

    pub fn status(&self, status: Status) {
        let _ = self.0.SetIsEnabled(status != Status::Stopped);
        let _ = self.0.SetPlaybackStatus(match status {
            Status::Playing => MediaPlaybackStatus::Playing,
            Status::Paused => MediaPlaybackStatus::Paused,
            Status::Loading => MediaPlaybackStatus::Changing,
            Status::Stopped => MediaPlaybackStatus::Closed,
        });
    }

    pub fn song(&self, song: &Song) {
        let show = || {
            let shown = self.0.DisplayUpdater()?;
            shown.SetType(MediaPlaybackType::Music)?;
            let music = shown.MusicProperties()?;
            music.SetTitle(&HSTRING::from(&song.title))?;
            music.SetArtist(&HSTRING::from(song.artist.as_deref().unwrap_or_default()))?;
            music.SetAlbumTitle(&HSTRING::from(song.album.as_deref().unwrap_or_default()))?;
            shown.Update()
        };
        let _: windows::core::Result<()> = show();
    }
}
