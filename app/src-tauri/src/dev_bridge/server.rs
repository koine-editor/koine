use std::io::Read;
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::AppHandle;
use tiny_http::{Header, Method, Request, Response, Server};

use super::security::{allowed, random_token, verify_password};
use super::{rpc, Shared, FEATURES, PROTOCOL, SESSION_TTL};

const MAX_BODY: u64 = 32 * 1024 * 1024;
const MAX_ACTIVE: usize = 32;
const AUTH_FAILURES_PER_MINUTE: u32 = 8;

pub(super) fn spawn_accept_loop(
    server: Arc<Server>,
    app: AppHandle,
    shared: Arc<Shared>,
    stop: Arc<AtomicBool>,
) -> JoinHandle<()> {
    thread::spawn(move || {
        while !stop.load(Ordering::SeqCst) {
            match server.recv_timeout(Duration::from_millis(200)) {
                Ok(Some(request)) => {
                    let app = app.clone();
                    let shared = shared.clone();
                    thread::spawn(move || handle_request(app, shared, request));
                }
                Ok(None) => {}
                Err(_) => break,
            }
        }
    })
}

fn json_response(status: u16, value: Value) -> Response<std::io::Cursor<Vec<u8>>> {
    Response::from_string(value.to_string())
        .with_status_code(status)
        .with_header(
            Header::from_bytes("Content-Type", "application/json; charset=utf-8")
                .expect("static header"),
        )
        .with_header(Header::from_bytes("Cache-Control", "no-store").expect("static header"))
}

fn respond_error(request: Request, status: u16, code: &str, message: impl Into<String>) {
    let message = message.into();
    let _ = request.respond(json_response(
        status,
        json!({ "ok": false, "error": { "code": code, "message": message } }),
    ));
}

fn read_body(request: &mut Request) -> Result<Vec<u8>, String> {
    if request
        .body_length()
        .is_some_and(|length| length as u64 > MAX_BODY)
    {
        return Err(format!("Request body exceeds {MAX_BODY} bytes"));
    }
    let mut output = Vec::new();
    request
        .as_reader()
        .take(MAX_BODY + 1)
        .read_to_end(&mut output)
        .map_err(|e| e.to_string())?;
    if output.len() as u64 > MAX_BODY {
        return Err(format!("Request body exceeds {MAX_BODY} bytes"));
    }
    Ok(output)
}

fn has_json_content_type(request: &Request) -> bool {
    request
        .headers()
        .iter()
        .find(|header| header.field.equiv("Content-Type"))
        .is_some_and(|header| {
            header
                .value
                .as_str()
                .split(';')
                .next()
                .is_some_and(|value| value.trim().eq_ignore_ascii_case("application/json"))
        })
}

fn host_matches(raw: &str, peer: IpAddr) -> bool {
    let raw = raw.trim();
    let host = if let Some(value) = raw.strip_prefix('[') {
        value.split_once(']').map_or(value, |(address, _)| address)
    } else {
        raw.rsplit_once(':').map_or(raw, |(address, _)| address)
    };
    if host.eq_ignore_ascii_case("localhost") {
        return peer.is_loopback();
    }
    host.parse::<IpAddr>().is_ok_and(|address| {
        address == peer
            || matches!(
                (address, peer),
                (IpAddr::V6(left), IpAddr::V4(right))
                    if left.to_ipv4_mapped() == Some(right)
            )
    })
}

fn host_allowed(request: &Request, peer: IpAddr) -> bool {
    request
        .headers()
        .iter()
        .find(|header| header.field.equiv("Host"))
        .is_some_and(|header| host_matches(header.value.as_str(), peer))
}

fn bearer(request: &Request) -> Option<&str> {
    request
        .headers()
        .iter()
        .find(|header| header.field.equiv("Authorization"))
        .and_then(|header| header.value.as_str().strip_prefix("Bearer "))
}

fn issue_session(shared: &Shared, ip: IpAddr) -> String {
    let token = random_token();
    shared.sessions.lock().unwrap().insert(
        token.clone(),
        super::Session {
            ip,
            expires: Instant::now() + SESSION_TTL,
        },
    );
    token
}

fn authenticated(shared: &Shared, request: &Request, ip: IpAddr) -> bool {
    let Some(token) = bearer(request) else {
        return false;
    };
    let mut sessions = shared.sessions.lock().unwrap();
    let now = Instant::now();
    sessions.retain(|_, session| session.expires > now);
    sessions
        .get(token)
        .is_some_and(|session| session.ip == ip && session.expires > now)
}

struct ActiveGuard<'a>(&'a AtomicUsize);

impl Drop for ActiveGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

fn parse_json_body(request: &mut Request) -> Result<Value, String> {
    let bytes = read_body(request)?;
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}

fn handle_request(app: AppHandle, shared: Arc<Shared>, mut request: Request) {
    let active = shared.active.fetch_add(1, Ordering::SeqCst) + 1;
    if active > MAX_ACTIVE {
        shared.active.fetch_sub(1, Ordering::SeqCst);
        respond_error(request, 503, "busy", "Too many concurrent developer requests");
        return;
    }
    let _guard = ActiveGuard(&shared.active);
    let Some(peer) = request.remote_addr().map(|value| value.ip()) else {
        respond_error(request, 400, "bad_request", "Missing client address");
        return;
    };
    let whitelist = shared.whitelist.lock().unwrap().clone();
    if !allowed(&whitelist, peer) {
        respond_error(request, 403, "ip_not_allowed", "Client IP is not allowed");
        return;
    }
    if !host_allowed(&request, peer) {
        respond_error(
            request,
            403,
            "invalid_host",
            "Host header does not match this machine",
        );
        return;
    }
    let path = request.url().split('?').next().unwrap_or("/").to_string();
    if request.method() == &Method::Get && path == "/v1/health" {
        let _ = request.respond(json_response(
            200,
            json!({
                "ok": true,
                "protocol": PROTOCOL,
                "app": "Koine",
                "version": env!("CARGO_PKG_VERSION"),
                "features": FEATURES,
            }),
        ));
        return;
    }
    if request.method() == &Method::Post && path == "/v1/auth" {
        if !has_json_content_type(&request) {
            respond_error(request, 415, "json_required", "Use application/json");
            return;
        }
        let payload = match parse_json_body(&mut request) {
            Ok(value) => value,
            Err(error) => {
                respond_error(request, 400, "bad_request", error);
                return;
            }
        };
        let now = Instant::now();
        let mut failures = shared.failures.lock().unwrap();
        let entry = failures.entry(peer).or_insert((0, now));
        if now.duration_since(entry.1) > Duration::from_secs(60) {
            *entry = (0, now);
        }
        if entry.0 >= AUTH_FAILURES_PER_MINUTE {
            drop(failures);
            respond_error(
                request,
                429,
                "too_many_attempts",
                "Too many authentication attempts",
            );
            return;
        }
        let password = payload
            .get("password")
            .and_then(Value::as_str)
            .unwrap_or("");
        let encoded = shared.password_hash.lock().unwrap().clone();
        if !verify_password(password, &encoded) {
            entry.0 += 1;
            drop(failures);
            respond_error(request, 401, "invalid_password", "Invalid developer bridge password");
            return;
        }
        failures.remove(&peer);
        drop(failures);
        let token = issue_session(&shared, peer);
        let _ = request.respond(json_response(200, json!({ "ok": true, "token": token })));
        return;
    }
    if request.method() == &Method::Post && path == "/v1/rpc" {
        if !has_json_content_type(&request) {
            respond_error(request, 415, "json_required", "Use application/json");
            return;
        }
        if !authenticated(&shared, &request, peer) {
            respond_error(request, 401, "unauthorized", "Authenticate first");
            return;
        }
        let payload = match parse_json_body(&mut request) {
            Ok(value) => value,
            Err(error) => {
                respond_error(request, 400, "bad_request", error);
                return;
            }
        };
        let method = payload.get("method").and_then(Value::as_str).unwrap_or("");
        let params = payload.get("params").cloned().unwrap_or_else(|| json!({}));
        match rpc::run_rpc(&app, &shared, method, &params) {
            Ok(result) => {
                let _ = request.respond(json_response(200, json!({ "ok": true, "result": result })));
            }
            Err(error) => {
                let _ = request.respond(json_response(
                    200,
                    json!({ "ok": false, "error": { "code": "rpc_failed", "message": error } }),
                ));
            }
        }
        return;
    }
    let _ = request.respond(json_response(404, json!({ "ok": false })));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_header_matches_peer_and_rejects_rebinding() {
        let localhost: IpAddr = "127.0.0.1".parse().unwrap();
        let remote: IpAddr = "10.0.0.5".parse().unwrap();
        assert!(host_matches("127.0.0.1:17331", localhost));
        assert!(host_matches("localhost:17331", localhost));
        assert!(host_matches("[::1]:17331", "::1".parse().unwrap()));
        assert!(!host_matches("evil.example:17331", localhost));
        assert!(!host_matches("localhost:17331", remote));
        assert!(!host_matches("127.0.0.1:17331", remote));
    }
}
