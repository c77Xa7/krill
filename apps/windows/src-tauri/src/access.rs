//! Logging in to Cloudflare Access with the default browser, for a server published behind it.
//!
//! The way `cloudflared access login` does it: the browser opens Access's login page on the
//! server's own address, with a public key made for this one login. After the login, Cloudflare's
//! relay hands over the application token ("pass") encrypted for that key. The web view then sends
//! the pass as `cf-access-token` with every request to that server, and only there: API calls,
//! covers, music and downloads. The web app never sees it.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::prelude::{Engine, BASE64_STANDARD, BASE64_URL_SAFE, BASE64_URL_SAFE_NO_PAD};
use crypto_box::aead::{Aead, OsRng};
use crypto_box::{Nonce, PublicKey, SalsaBox, SecretKey};
use keyring::Entry;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_opener::OpenerExt;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

const RELAY: &str = "https://login.cloudflareaccess.org/transfer/";
const TEAM_DOMAIN: &str = ".cloudflareaccess.com";
const HEADER: &str = "cf-access-token";
/// How long the browser has for the login.
const PATIENCE: Duration = Duration::from_secs(5 * 60);

/// Credential Manager holds at most 2,560 bytes in one entry; a pass fits in a cookie (4 KB).
const PART: usize = 2500;
const PARTS: [&str; 2] = ["access-pass", "access-pass-2"];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Pass {
    origin: String,
    token: String,
}

/// The pass in use, and which login is the current one: a cancelled one keeps no pass.
#[derive(Default)]
pub struct Access {
    pass: Mutex<Option<Pass>>,
    attempt: AtomicU64,
}

impl Access {
    fn pass(&self) -> MutexGuard<'_, Option<Pass>> {
        self.pass.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn token_for(&self, url: &str) -> Option<String> {
        let origin = https_origin(url)?;
        let pass = self.pass();
        pass.as_ref()
            .filter(|p| p.origin == origin)
            .map(|p| p.token.clone())
    }
}

/// The origin of an https address. A pass is never asked for or sent over plain HTTP.
fn https_origin(url: &str) -> Option<String> {
    let url = Url::parse(url).ok()?;
    (url.scheme() == "https").then(|| url.origin().ascii_serialization())
}

fn is_team_domain(host: &str) -> bool {
    host.ends_with(TEAM_DOMAIN)
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

fn tls() -> TlsConfig {
    TlsConfig::builder()
        .provider(TlsProvider::NativeTls)
        .root_certs(RootCerts::PlatformVerifier)
        .build()
}

/// For a track (audio/source.rs): only the answer must come in time, its body takes as long as it does.
/// No redirects: one would take the pass elsewhere.
#[cfg(windows)]
pub fn stream_http() -> ureq::Agent {
    ureq::Agent::config_builder()
        .tls_config(tls())
        .timeout_connect(Some(Duration::from_secs(10)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .max_redirects(0)
        .max_redirects_will_error(false)
        .http_status_as_error(false)
        .build()
        .into()
}

/// The header that lets a request outside the web view through Access, if this address needs one.
#[cfg(windows)]
pub fn pass_header(app: &AppHandle, url: &str) -> Option<(&'static str, String)> {
    Some((HEADER, app.state::<Access>().token_for(url)?))
}

/// Requests outside the web view: Windows' own certificate store. With no `redirects` allowed, a
/// redirect is an answer.
pub fn http(timeout: Duration, redirects: u32) -> ureq::Agent {
    ureq::Agent::config_builder()
        .tls_config(tls())
        .timeout_global(Some(timeout))
        .max_redirects(redirects)
        .max_redirects_will_error(false)
        .http_status_as_error(false)
        .build()
        .into()
}

/// Whether Access sends this address to its login page, with the pass if there is one.
fn login_needed(origin: &str, token: Option<&str>) -> bool {
    let mut request = http(Duration::from_secs(10), 0).get(format!("{origin}/api/health"));
    if let Some(token) = token {
        request = request.header(HEADER, token);
    }
    let Ok(response) = request.call() else {
        return false; // not reachable at all
    };
    response
        .headers()
        .get("location")
        .filter(|_| response.status().is_redirection())
        .and_then(|l| Url::parse(l.to_str().ok()?).ok())
        .is_some_and(|l| l.host_str().is_some_and(is_team_domain))
}

/// What Access says about the application in front of an address, signed by Cloudflare.
#[derive(Deserialize)]
struct Application {
    #[serde(rename = "type")]
    kind: String,
    hostname: String,
    auth_domain: String,
    aud: String,
    iat: i64,
}

#[derive(Deserialize)]
struct Keys {
    keys: Vec<Key>,
}

#[derive(Deserialize)]
struct Key {
    kid: String,
    n: String,
    e: String,
}

fn claims<T: serde::de::DeserializeOwned>(jwt: &str) -> Option<T> {
    let body = BASE64_URL_SAFE_NO_PAD.decode(jwt.split('.').nth(1)?).ok()?;
    serde_json::from_slice(&body).ok()
}

fn signed_by(jwt: &str, keys: &Keys) -> Option<()> {
    #[derive(Deserialize)]
    struct Header {
        alg: String,
        kid: String,
    }
    let (message, signature) = jwt.rsplit_once('.')?;
    let decode = |v: &str| BASE64_URL_SAFE_NO_PAD.decode(v).ok();
    let header: Header = serde_json::from_slice(&decode(message.split('.').next()?)?).ok()?;
    let key = keys.keys.iter().find(|k| k.kid == header.kid)?;
    let (n, e) = (decode(&key.n)?, decode(&key.e)?);
    (header.alg == "RS256").then_some(())?;
    ring::signature::RsaPublicKeyComponents { n: &n, e: &e }
        .verify(
            &ring::signature::RSA_PKCS1_2048_8192_SHA256,
            message.as_bytes(),
            &decode(signature)?,
        )
        .ok()
}

/// The application's ID, once it is sure that it belongs to `host`. Without this check a hostile
/// server could name another application, and be sent the pass for that one.
fn verified_aud(jwt: &str, keys: &Keys, host: &str, now: i64) -> Option<String> {
    signed_by(jwt, keys)?;
    let app: Application = claims(jwt)?;
    let fresh = (now - 24 * 3600..=now + 300).contains(&app.iat);
    (app.kind == "match" && app.hostname.eq_ignore_ascii_case(host) && fresh && !app.aud.is_empty())
        .then_some(app.aud)
}

fn find_application(origin: &str) -> Result<String, String> {
    const NOT_FOUND: &str = "Cloudflare Access did not say which login belongs to this address.";
    let http = http(Duration::from_secs(10), 0);
    let answer = http
        .head(format!("{origin}/"))
        .header("cf-access-metadata-request", "true")
        .call()
        .map_err(|e| format!("Couldn’t reach the server: {e}"))?;
    let jwt = answer
        .headers()
        .get("cf-access-metadata")
        .and_then(|v| v.to_str().ok())
        .ok_or(NOT_FOUND)?;
    let team = claims::<Application>(jwt)
        .map(|a| a.auth_domain.to_ascii_lowercase())
        .filter(|d| is_team_domain(d))
        .ok_or(NOT_FOUND)?;
    let keys = http
        .get(format!("https://{team}/cdn-cgi/access/certs"))
        .call()
        .and_then(|mut r| r.body_mut().read_to_vec())
        .map_err(|e| format!("Couldn’t reach Cloudflare Access: {e}"))?;
    let keys: Keys = serde_json::from_slice(&keys).map_err(|_| NOT_FOUND)?;
    let host = Url::parse(origin).ok();
    let host = host.as_ref().and_then(Url::host_str).unwrap_or_default();
    verified_aud(jwt, &keys, host, now()).ok_or_else(|| NOT_FOUND.into())
}

/// The login page: Access shows it on the server's own address and then hands the pass to the relay.
fn login_page(origin: &str, aud: &str, public_key: &str) -> Result<Url, String> {
    let parse = |params: &[(&str, &str)], path: &str| {
        Url::parse_with_params(&format!("{origin}{path}"), params).map_err(|e| e.to_string())
    };
    let own = [("aud", aud), ("token", public_key)];
    let back = parse(&own, "/")?;
    let more = [
        ("redirect_url", back.as_str()),
        ("send_org_token", "true"),
        ("edge_token_transfer", "true"),
    ];
    parse(&[&own[..], &more[..]].concat(), "/cdn-cgi/access/cli")
}

/// Open the relay's answer. It also holds a pass for the whole team, which Krill does not keep.
fn open_answer(secret: &SecretKey, sender: &str, body: &str) -> Option<String> {
    #[derive(Deserialize)]
    struct Answer {
        app_token: String,
    }
    let sender: [u8; 32] = BASE64_URL_SAFE.decode(sender).ok()?.try_into().ok()?;
    let sealed = BASE64_STANDARD.decode(body.trim()).ok()?;
    let (nonce, sealed) = sealed.split_at_checked(24)?;
    let open = SalsaBox::new(&PublicKey::from(sender), secret)
        .decrypt(Nonce::from_slice(nonce), sealed)
        .ok()?;
    serde_json::from_slice::<Answer>(&open)
        .ok()
        .map(|a| a.app_token)
}

/// When a pass ends, if it is one for this application.
fn pass_end(token: &str, aud: &str) -> Option<i64> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Aud {
        One(String),
        Many(Vec<String>),
    }
    #[derive(Deserialize)]
    struct Claims {
        aud: Aud,
        exp: i64,
    }
    let claims: Claims = claims(token)?;
    let ours = match claims.aud {
        Aud::One(a) => a == aud,
        Aud::Many(all) => all.iter().any(|a| a == aud),
    };
    ours.then_some(claims.exp)
}

/// Wait for the login in the browser. `None`: cancelled.
fn wait_for_pass(
    secret: &SecretKey,
    public_key: &str,
    current: impl Fn() -> bool,
) -> Result<Option<String>, String> {
    let http = http(Duration::from_secs(60), 0);
    let start = Instant::now();
    while start.elapsed() < PATIENCE {
        let answer = http.get(format!("{RELAY}{public_key}")).call();
        if !current() {
            return Ok(None);
        }
        match answer {
            Ok(mut r) if r.status().as_u16() == 200 => {
                let sender = r.headers().get("service-public-key").cloned();
                let sender = sender.as_ref().and_then(|v| v.to_str().ok());
                let body = r.body_mut().read_to_string().map_err(|e| e.to_string())?;
                return sender
                    .and_then(|s| open_answer(secret, s, &body))
                    .map(Some)
                    .ok_or_else(|| "Cloudflare’s answer could not be read.".into());
            }
            // The relay holds each request for a while, then answers "not yet".
            Ok(r) if !r.status().is_server_error() => {}
            Err(ureq::Error::Timeout(_)) => {}
            Ok(r) => return Err(format!("Cloudflare’s login relay failed ({}).", r.status())),
            Err(e) => return Err(format!("Couldn’t reach Cloudflare’s login relay: {e}")),
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    Err("The login in the browser took too long. Try again.".into())
}

/// Does this server want an Access login now?
#[tauri::command]
pub async fn access_needed(app: AppHandle, url: String) -> bool {
    let Some(origin) = https_origin(&url) else {
        return false;
    };
    let token = app.state::<Access>().token_for(&origin);
    tauri::async_runtime::spawn_blocking(move || login_needed(&origin, token.as_deref()))
        .await
        .unwrap_or(false)
}

/// Log in with the default browser and keep the pass. `false`: cancelled.
#[tauri::command]
pub async fn access_login(app: AppHandle, url: String) -> Result<bool, String> {
    // WebKitGTK gives no way to add the pass to the page's requests.
    if cfg!(target_os = "linux") {
        return Err("Krill for Linux can’t get through a Cloudflare Access login. Use Krill in your browser, or reach the server another way, such as Tailscale.".into());
    }
    let origin = https_origin(&url).ok_or("Cloudflare Access needs an https:// address.")?;
    let attempt = app.state::<Access>().attempt.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn_blocking(move || {
        let access = app.state::<Access>();
        let current = || access.attempt.load(Ordering::SeqCst) == attempt;
        let aud = find_application(&origin)?;
        let secret = SecretKey::generate(&mut OsRng);
        let public_key = BASE64_URL_SAFE.encode(secret.public_key().as_bytes());
        let page = login_page(&origin, &aud, &public_key)?;
        if !current() {
            return Ok(false);
        }
        app.opener()
            .open_url(page.as_str(), None::<&str>)
            .map_err(|e| format!("Couldn’t open your browser: {e}"))?;
        let Some(token) = wait_for_pass(&secret, &public_key, current)? else {
            return Ok(false);
        };
        if pass_end(&token, &aud).is_none_or(|end| end <= now()) {
            return Err("Cloudflare sent a pass for something else.".into());
        }
        let pass = Pass { origin, token };
        // Not kept: the login is asked for again after a restart.
        let _ = save(&pass);
        *access.pass() = Some(pass);
        watch(&app);
        super::show(&app);
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn access_cancel(app: AppHandle) {
    app.state::<Access>().attempt.fetch_add(1, Ordering::SeqCst);
}

/// Signed in to `server`: a pass for another address is of no more use.
pub fn keep_only(app: &AppHandle, server: &str) {
    let access = app.state::<Access>();
    let mut pass = access.pass();
    if pass
        .as_ref()
        .is_some_and(|p| https_origin(server).as_ref() != Some(&p.origin))
    {
        *pass = None;
        let _ = delete();
    }
}

fn entries() -> Result<Vec<Entry>, keyring::Error> {
    PARTS
        .iter()
        .map(|user| Entry::new(super::session::SERVICE, user))
        .collect()
}

fn split(json: &[u8]) -> Option<Vec<&[u8]>> {
    let parts: Vec<_> = json.chunks(PART).collect();
    (parts.len() <= PARTS.len()).then_some(parts)
}

fn save(pass: &Pass) -> Result<(), String> {
    delete()?;
    let json = serde_json::to_vec(pass).map_err(|e| e.to_string())?;
    let parts = split(&json).ok_or("The pass is too long to keep.")?;
    for (entry, part) in entries().map_err(|e| e.to_string())?.iter().zip(parts) {
        entry.set_secret(part).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn load() -> Option<Pass> {
    let mut json = Vec::new();
    for entry in entries().ok()? {
        match entry.get_secret() {
            Ok(part) => json.extend(part),
            Err(_) => break,
        }
    }
    serde_json::from_slice(&json).ok()
}

fn delete() -> Result<(), String> {
    for entry in entries().map_err(|e| e.to_string())? {
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(())
}

/// At start, before the page asks for anything: the kept pass, and the handler that sends it.
pub fn start(app: &AppHandle) -> tauri::Result<()> {
    *app.state::<Access>().pass() = load();
    #[cfg(windows)]
    if let Some(window) = app.get_webview_window(super::MAIN) {
        let app = app.clone();
        window.with_webview(move |webview| {
            let _ = webview::send_pass(&webview.controller(), app);
        })?;
    }
    watch(app);
    Ok(())
}

/// Have the web view show us its requests to the server the pass is for.
#[cfg(windows)]
fn watch(app: &AppHandle) {
    let access = app.state::<Access>();
    let origin = access.pass().as_ref().map(|p| p.origin.clone());
    if let (Some(origin), Some(window)) = (origin, app.get_webview_window(super::MAIN)) {
        let _ = window.with_webview(move |webview| {
            let _ = webview::watch(&webview.controller(), &origin);
        });
    }
}

#[cfg(not(windows))]
fn watch(_: &AppHandle) {}

#[cfg(windows)]
mod webview {
    use tauri::{AppHandle, Manager};
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
    };
    use webview2_com::{take_pwstr, WebResourceRequestedEventHandler};
    use windows_core::{Result, HSTRING, PWSTR};

    pub fn send_pass(controller: &ICoreWebView2Controller, app: AppHandle) -> Result<()> {
        let handler = WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            // SAFETY: COM calls on the web view's own thread, with the arguments it handed over.
            unsafe {
                let request = args.Request()?;
                let mut uri = PWSTR::null();
                request.Uri(&mut uri)?;
                if let Some(token) = app.state::<super::Access>().token_for(&take_pwstr(uri)) {
                    let name = HSTRING::from(super::HEADER);
                    request.Headers()?.SetHeader(&name, &HSTRING::from(token))?;
                }
            }
            Ok(())
        }));
        let mut registration = Default::default();
        // SAFETY: called on the web view's thread (`with_webview`).
        unsafe {
            controller
                .CoreWebView2()?
                .add_WebResourceRequested(&handler, &mut registration)
        }
    }

    pub fn watch(controller: &ICoreWebView2Controller, origin: &str) -> Result<()> {
        let filter = HSTRING::from(format!("{origin}/*"));
        // SAFETY: called on the web view's thread (`with_webview`).
        unsafe {
            controller
                .CoreWebView2()?
                .AddWebResourceRequestedFilter(&filter, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ISSUED: i64 = 1_700_000_000;

    /// Metadata as Cloudflare signs it, for krill.test, and the public key (made for this test).
    fn fixture() -> (Keys, String) {
        let json: serde_json::Value =
            serde_json::from_str(include_str!("access_fixture.json")).unwrap();
        (
            serde_json::from_value(json.clone()).unwrap(),
            json["metadata"].as_str().unwrap().into(),
        )
    }

    #[test]
    fn sends_the_pass_to_its_own_https_origin_only() {
        let access = Access::default();
        *access.pass() = Some(Pass {
            origin: "https://krill.test".into(),
            token: "pass".into(),
        });
        let sent = |url| access.token_for(url).is_some();
        assert!(sent("https://krill.test/api/tracks?x=1"));
        assert!(sent("https://KRILL.test:443/"));
        assert!(!sent("http://krill.test/"));
        assert!(!sent("https://krill.test:8443/"));
        assert!(!sent("https://krill.test.evil.test/"));
        assert!(!sent("https://krill.test@evil.test/"));
    }

    #[test]
    fn believes_only_fresh_signed_metadata_for_the_same_host() {
        let (keys, jwt) = fixture();
        let aud = |jwt: &str, host, now| verified_aud(jwt, &keys, host, now);
        assert_eq!(
            aud(&jwt, "krill.test", ISSUED + 60).as_deref(),
            Some("app-1")
        );
        assert_eq!(aud(&jwt, "evil.test", ISSUED + 60), None);
        assert_eq!(aud(&jwt, "krill.test", ISSUED + 25 * 3600), None);

        // The same signature under other claims.
        let parts: Vec<_> = jwt.split('.').collect();
        let body = BASE64_URL_SAFE_NO_PAD.decode(parts[1]).unwrap();
        let body = String::from_utf8(body).unwrap().replace("app-1", "app-2");
        let body = BASE64_URL_SAFE_NO_PAD.encode(body);
        let forged = [parts[0], &body, parts[2]].join(".");
        assert_eq!(aud(&forged, "krill.test", ISSUED + 60), None);
    }

    #[test]
    fn asks_only_cloudflares_team_domains_for_keys() {
        assert!(is_team_domain("team.cloudflareaccess.com"));
        assert!(!is_team_domain("cloudflareaccess.com.evil.test"));
        assert!(!is_team_domain("evil.test/x.cloudflareaccess.com"));
        assert!(!is_team_domain("evilcloudflareaccess.com"));
    }

    #[test]
    fn builds_the_login_page_on_the_servers_address() {
        let page = login_page("https://krill.test", "app-1", "a-_=").unwrap();
        assert!(page
            .as_str()
            .starts_with("https://krill.test/cdn-cgi/access/cli?"));
        let query: std::collections::HashMap<_, _> = page.query_pairs().into_owned().collect();
        assert_eq!(query["token"], "a-_=");
        assert_eq!(query["edge_token_transfer"], "true");
        let back = Url::parse(&query["redirect_url"]).unwrap();
        assert_eq!(back.host_str(), Some("krill.test"));
        assert!(back.query_pairs().any(|(k, v)| k == "aud" && v == "app-1"));
    }

    #[test]
    fn opens_an_answer_sealed_for_this_login_only() {
        let (mine, relay) = (
            SecretKey::generate(&mut OsRng),
            SecretKey::generate(&mut OsRng),
        );
        let nonce = [7u8; 24];
        let sealed = SalsaBox::new(&mine.public_key(), &relay)
            .encrypt(
                Nonce::from_slice(&nonce),
                &br#"{"app_token":"pass","org_token":"team"}"#[..],
            )
            .unwrap();
        let body = BASE64_STANDARD.encode([&nonce[..], &sealed].concat());
        let sender = BASE64_URL_SAFE.encode(relay.public_key().as_bytes());
        assert_eq!(open_answer(&mine, &sender, &body).as_deref(), Some("pass"));
        let other = SecretKey::generate(&mut OsRng);
        assert_eq!(open_answer(&other, &sender, &body), None);
        assert_eq!(open_answer(&mine, &sender, "c2hvcnQ="), None);
    }

    #[test]
    fn takes_a_pass_for_this_application_only() {
        let token = |claims: &str| format!("h.{}.s", BASE64_URL_SAFE_NO_PAD.encode(claims));
        let many = token(r#"{"aud":["app-1"],"exp":5}"#);
        assert_eq!(pass_end(&many, "app-1"), Some(5));
        assert_eq!(
            pass_end(&token(r#"{"aud":"app-1","exp":5}"#), "app-1"),
            Some(5)
        );
        assert_eq!(pass_end(&many, "app-2"), None);
        assert_eq!(pass_end("nonsense", "app-1"), None);
    }

    #[test]
    fn splits_a_long_pass_over_two_entries() {
        assert_eq!(split(&[0; 2500]).unwrap().len(), 1);
        assert_eq!(split(&[0; 4096]).unwrap().len(), 2);
        assert!(split(&[0; 5001]).is_none());
    }
}
