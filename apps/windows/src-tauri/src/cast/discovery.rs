//! The known Chromecasts. Windows' own mDNS (DNS-SD) search follows them all the time, and its firewall
//! already lets it through; `search` adds what it misses, and on Linux finds them all.

use serde::Serialize;
use tauri::{AppHandle, Manager};

use super::{lock, tell, Casting, Event};

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Device {
    pub id: String,
    pub name: String,
    pub model: String,
    #[serde(skip)]
    pub address: String,
    #[serde(skip)]
    pub port: u16,
}

impl Device {
    /// From what the device says about itself: `id=…`, `fn=` its name, `md=` its model.
    pub fn new(text: &[String], addresses: &[String], port: Option<u16>) -> Option<Self> {
        let value = |key: &str| {
            let of = |t: &String| Some(t.strip_prefix(key)?.strip_prefix('=')?.to_string());
            text.iter().find_map(of).filter(|v| !v.is_empty())
        };
        let ipv4 = addresses.iter().find(|a| !a.contains(':'));
        Some(Self {
            id: value("id")?,
            name: value("fn")?,
            model: value("md").unwrap_or_default(),
            address: ipv4.or(addresses.first())?.clone(),
            port: port?,
        })
    }
}

#[derive(Default)]
pub struct Discovery {
    #[cfg(windows)]
    system: system::Search,
    /// What Krill's own last search found.
    pub searched: Vec<Device>,
    told: Vec<Device>,
}

impl Discovery {
    pub fn devices(&self) -> Vec<Device> {
        self.told.clone()
    }

    /// Those Windows' search found.
    fn system_devices(&self) -> Vec<Device> {
        #[cfg(windows)]
        return self.system.devices();
        #[cfg(not(windows))]
        vec![]
    }

    /// How many of them Windows' search found.
    pub fn windows(&self) -> usize {
        self.system_devices().len()
    }

    /// Without Windows' search there is still Krill's own.
    pub fn start(&mut self, _app: &AppHandle) {
        #[cfg(windows)]
        self.system.start(_app);
    }

    /// The devices, if they changed: Windows reports every sign of life.
    fn changed(&mut self) -> Option<Vec<Device>> {
        let mut devices = self.system_devices();
        devices.extend(self.searched.iter().cloned());
        devices.sort_by_key(|d| (d.name.to_lowercase(), d.id.clone()));
        devices.dedup_by(|a, b| a.id == b.id); // found by both searches, or through two network cards
        if devices == self.told {
            return None;
        }
        self.told = devices.clone();
        Some(devices)
    }
}

pub fn change(app: &AppHandle, apply: impl FnOnce(&mut Discovery)) {
    let casting = app.state::<Casting>();
    let mut discovery = lock(&casting.discovery);
    apply(&mut discovery);
    let changed = discovery.changed();
    drop(discovery);
    if let Some(devices) = changed {
        tell(app, Event::Devices { devices });
    }
}

/// Windows' own search.
#[cfg(windows)]
mod system {
    use std::collections::HashMap;

    use tauri::AppHandle;
    use windows::core::{h, Interface, Ref, HSTRING};
    use windows::Devices::Enumeration::{
        DeviceInformation, DeviceInformationKind, DeviceInformationUpdate, DeviceWatcher,
    };
    use windows::Foundation::{IPropertyValue, IReference, TypedEventHandler};

    use super::{change, Device};

    const PORT: &str = "System.Devices.Dnssd.PortNumber";
    const TEXT: &str = "System.Devices.Dnssd.TextAttributes";
    const ADDRESS: &str = "System.Devices.IpAddress";

    #[derive(Default)]
    pub struct Search {
        watcher: Option<DeviceWatcher>,
        /// Windows' own ID for each find, and the find. Changes are applied to it.
        found: HashMap<String, DeviceInformation>,
    }

    impl Search {
        pub fn devices(&self) -> Vec<Device> {
            self.found.values().filter_map(read).collect()
        }

        pub fn start(&mut self, app: &AppHandle) {
            if self.watcher.is_none() {
                self.watcher = watch(app).ok();
            }
        }
    }

    fn watch(app: &AppHandle) -> windows::core::Result<DeviceWatcher> {
        let chromecasts = h!("System.Devices.AepService.ProtocolId:={4526e8c1-8aac-4153-9b16-55e86ada0e54} AND System.Devices.Dnssd.Domain:=\"local\" AND System.Devices.Dnssd.ServiceName:=\"_googlecast._tcp\"");
        let details: windows_collections::IIterable<HSTRING> =
            [PORT, TEXT, ADDRESS].map(HSTRING::from).to_vec().into();
        let watcher = DeviceInformation::CreateWatcherWithKindAqsFilterAndAdditionalProperties(
            chromecasts,
            &details,
            DeviceInformationKind::AssociationEndpointService,
        )?;
        let on = app.clone();
        watcher.Added(&TypedEventHandler::new(
            move |_, found: Ref<DeviceInformation>| {
                let found = found.ok()?.clone();
                let id = found.Id()?.to_string();
                change(&on, |all| _ = all.system.found.insert(id, found));
                Ok(())
            },
        ))?;
        let on = app.clone();
        watcher.Updated(&TypedEventHandler::new(
            move |_, update: Ref<DeviceInformationUpdate>| {
                let update = update.ok()?;
                let id = update.Id()?.to_string();
                change(&on, |all| {
                    if let Some(found) = all.system.found.get(&id) {
                        let _ = found.Update(update);
                    }
                });
                Ok(())
            },
        ))?;
        let on = app.clone();
        watcher.Removed(&TypedEventHandler::new(
            move |_, gone: Ref<DeviceInformationUpdate>| {
                let id = gone.ok()?.Id()?.to_string();
                change(&on, |all| _ = all.system.found.remove(&id));
                Ok(())
            },
        ))?;
        watcher.Start()?;
        Ok(watcher)
    }

    fn read(found: &DeviceInformation) -> Option<Device> {
        let property = |name: &str| found.Properties().ok()?.Lookup(&HSTRING::from(name)).ok();
        let texts = |name: &str| -> Vec<String> {
            let mut out = windows::core::Array::<HSTRING>::new();
            property(name)
                .and_then(|v| v.cast::<IPropertyValue>().ok())
                .and_then(|v| v.GetStringArray(&mut out).ok());
            out.iter().map(HSTRING::to_string).collect()
        };
        let port = property(PORT)
            .and_then(|v| v.cast::<IReference<u16>>().ok())
            .and_then(|v| v.Value().ok());
        Device::new(&texts(TEXT), &texts(ADDRESS), port)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_a_device_says_about_itself() {
        let text = ["id=ab12", "rm", "md=Chromecast Audio", "fn=Küche=1"].map(String::from);
        let addresses = ["fe80::1", "192.0.2.7"].map(String::from);
        let device = Device::new(&text, &addresses, Some(8009)).unwrap();
        assert_eq!(
            (device.name.as_str(), device.model.as_str()),
            ("Küche=1", "Chromecast Audio")
        );
        assert_eq!(device.address, "192.0.2.7");
        assert!(Device::new(&text[..1], &addresses, Some(8009)).is_none()); // no name yet
        assert!(Device::new(&text, &[], Some(8009)).is_none());
    }
}
