//! The server address and device token, kept in Windows Credential Manager (T12.1).
//!
//! The web app holds the token in memory only and mirrors every change here, like the Android
//! plugin's encrypted store. The token is never logged.

use keyring::Entry;
use serde::{Deserialize, Serialize};

pub const SERVICE: &str = "io.github.c77xa7.krill";
const USER: &str = "device-token";

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub server_url: Option<String>,
    pub token: Option<String>,
}

pub fn entry() -> Result<Entry, String> {
    Entry::new(SERVICE, USER).map_err(|e| e.to_string())
}

/// The saved session; nothing saved (or an unreadable entry) is an empty session.
pub fn load(entry: &Entry) -> Result<Session, String> {
    match entry.get_password() {
        Ok(json) => Ok(serde_json::from_str(&json).unwrap_or_default()),
        Err(keyring::Error::NoEntry) => Ok(Session::default()),
        Err(e) => Err(e.to_string()),
    }
}

/// Keep the session; without a token (signed out) the credential is deleted.
pub fn save(entry: &Entry, session: &Session) -> Result<(), String> {
    if session.token.is_none() {
        return match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        };
    }
    let json = serde_json::to_string(session).map_err(|e| e.to_string())?;
    entry.set_password(&json).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_entry() -> Entry {
        keyring::set_default_credential_builder(keyring::mock::default_credential_builder());
        entry().unwrap()
    }

    #[test]
    fn saves_loads_and_deletes_on_sign_out() {
        let e = mock_entry();
        assert_eq!(load(&e).unwrap(), Session::default());
        let s = Session {
            server_url: Some("https://krill.test".into()),
            token: Some("device".into()),
        };
        save(&e, &s).unwrap();
        assert_eq!(load(&e).unwrap(), s);
        let signed_out = Session {
            server_url: s.server_url.clone(),
            token: None,
        };
        save(&e, &signed_out).unwrap();
        assert_eq!(load(&e).unwrap(), Session::default());
        // Signing out twice is fine.
        save(&e, &Session::default()).unwrap();
    }

    #[test]
    fn reads_the_web_apps_shape_and_ignores_extra_fields() {
        let s: Session = serde_json::from_str(
            r#"{"serverUrl":"https://k.test","token":"t","prefs":{"policy":"never"}}"#,
        )
        .unwrap();
        assert_eq!(s.server_url.as_deref(), Some("https://k.test"));
        assert_eq!(
            serde_json::to_string(&s).unwrap(),
            r#"{"serverUrl":"https://k.test","token":"t"}"#
        );
    }

    #[test]
    fn a_damaged_entry_is_an_empty_session() {
        let e = mock_entry();
        e.set_password("not json").unwrap();
        assert_eq!(load(&e).unwrap(), Session::default());
    }
}
