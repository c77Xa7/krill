//! Reading a page of another site for the web app: Mixcloud does not let a web page read its answer,
//! and MusicBrainz wants to know which app is asking. Only these few sites, and only to read.

use std::time::Duration;

use serde::Serialize;
use tauri::Url;
use ureq::ResponseExt;

const SITES: [&str; 6] = [
    "app.mixcloud.com",
    "www.mixcloud.com",
    "soundcloud.com",
    "on.soundcloud.com",
    "www.youtube.com",
    "musicbrainz.org",
];
const MOST: u64 = 5 * 1024 * 1024;

fn allowed(url: &str) -> bool {
    Url::parse(url).is_ok_and(|u| {
        u.scheme() == "https"
            && u.port().is_none()
            && u.host_str().is_some_and(|h| SITES.contains(&h))
    })
}

#[derive(Serialize)]
pub struct Page {
    /** Where the address led. */
    url: String,
    text: String,
}

#[tauri::command]
pub async fn fetch_outside(url: String) -> Result<Page, String> {
    if !allowed(&url) {
        return Err("Krill does not read this site.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let agent = crate::access::http(Duration::from_secs(20), 5);
        let mut r = agent
            .get(&url)
            .header(
                "User-Agent",
                concat!(
                    "Krill/",
                    env!("CARGO_PKG_VERSION"),
                    " ( https://krillfm.cc )"
                ),
            )
            .call()
            .map_err(|e| e.to_string())?;
        if !r.status().is_success() {
            return Err(r.status().to_string());
        }
        let url = r.get_uri().to_string();
        let text = r
            .body_mut()
            .with_config()
            .limit(MOST)
            .read_to_string()
            .map_err(|e| e.to_string())?;
        Ok(Page { url, text })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_the_sites_it_needs() {
        assert!(allowed("https://app.mixcloud.com/oembed/?format=json"));
        assert!(allowed("https://musicbrainz.org/ws/2/release-group"));
        assert!(!allowed("http://musicbrainz.org/"));
        assert!(!allowed("https://musicbrainz.org.evil.example/"));
        assert!(!allowed("https://musicbrainz.org@evil.example/"));
        assert!(!allowed("https://192.168.1.1/"));
    }
}
