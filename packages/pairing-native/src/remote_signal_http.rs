use crate::error::{PairingError, Result};
use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use hyper_util::rt::TokioIo;
use rustls::pki_types::ServerName;
use rustls::{ClientConfig, RootCertStore};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use tokio::net::TcpStream;

const SIGNAL_HTTP_TIMEOUT: Duration = Duration::from_secs(5);

static HTTPS_CONFIG: LazyLock<Arc<ClientConfig>> = LazyLock::new(|| {
    let mut roots = RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    #[allow(deprecated)] // Policy requires ring-only TLS (no aws-lc-rs).
    let mut provider = rustls::crypto::ring::default_provider();
    provider.cipher_suites = vec![
        rustls::crypto::ring::cipher_suite::TLS13_AES_128_GCM_SHA256,
        rustls::crypto::ring::cipher_suite::TLS13_AES_256_GCM_SHA384,
        rustls::crypto::ring::cipher_suite::TLS13_CHACHA20_POLY1305_SHA256,
    ];
    let config = ClientConfig::builder_with_provider(Arc::new(provider))
        .with_protocol_versions(&[&rustls::version::TLS13])
        .expect("tls13 config")
        .with_root_certificates(roots)
        .with_no_client_auth();
    Arc::new(config)
});

struct Endpoint {
    https: bool,
    host: String,
    port: u16,
    prefix: String,
}

fn parse_endpoint(base: &str) -> Result<Endpoint> {
    let (https, rest) = if let Some(rest) = base.strip_prefix("https://") {
        (true, rest)
    } else if cfg!(test) {
        let rest = base
            .strip_prefix("http://")
            .ok_or(PairingError::RemoteUnavailable)?;
        (false, rest)
    } else {
        return Err(PairingError::RemoteUnavailable);
    };
    let (authority, prefix) = rest
        .split_once('/')
        .map_or((rest, String::new()), |(a, p)| (a, format!("/{p}")));
    let (host, port) = if let Some((h, p)) = authority.rsplit_once(':') {
        let port = p
            .parse::<u16>()
            .map_err(|_| PairingError::RemoteUnavailable)?;
        (h.to_owned(), port)
    } else {
        (authority.to_owned(), if https { 443 } else { 80 })
    };
    if host.is_empty() || (!https && host != "127.0.0.1" && host != "localhost") {
        return Err(PairingError::RemoteUnavailable);
    }
    Ok(Endpoint {
        https,
        host,
        port,
        prefix: prefix.trim_end_matches('/').to_owned(),
    })
}

pub(super) async fn post_json<I: Serialize, O: for<'de> Deserialize<'de>>(
    base: &str,
    path: &str,
    payload: &I,
) -> Result<O> {
    post_json_with_timeout(base, path, payload, SIGNAL_HTTP_TIMEOUT).await
}

async fn post_json_with_timeout<I: Serialize, O: for<'de> Deserialize<'de>>(
    base: &str,
    path: &str,
    payload: &I,
    timeout: Duration,
) -> Result<O> {
    let ep = parse_endpoint(base)?;
    let bytes = serde_json::to_vec(payload).map_err(|_| PairingError::InvalidRequest)?;
    let host_header = if (ep.https && ep.port == 443) || (!ep.https && ep.port == 80) {
        ep.host.clone()
    } else {
        format!("{}:{}", ep.host, ep.port)
    };
    let req = Request::builder()
        .method("POST")
        .uri(format!("{}{}", ep.prefix, path))
        .header("host", host_header)
        .header("content-type", "application/json")
        .header("content-length", bytes.len().to_string())
        .header("connection", "close")
        .body(Body::from(bytes))
        .map_err(|_| PairingError::InvalidRequest)?;
    let (status, body) = tokio::time::timeout(timeout, async {
        let stream = TcpStream::connect((ep.host.as_str(), ep.port))
            .await
            .map_err(|_| PairingError::RemoteUnavailable)?;
        let response = if ep.https {
            let name = ServerName::try_from(ep.host.clone())
                .map_err(|_| PairingError::RemoteUnavailable)?;
            let tls = tokio_rustls::TlsConnector::from(HTTPS_CONFIG.clone())
                .connect(name, stream)
                .await
                .map_err(|_| PairingError::RemoteUnavailable)?;
            send_http(TokioIo::new(tls), req).await?
        } else {
            send_http(TokioIo::new(stream), req).await?
        };
        let status = response.status();
        let body = to_bytes(Body::new(response.into_body()), 64 * 1024)
            .await
            .map_err(|_| PairingError::RemoteUnavailable)?;
        Ok::<_, PairingError>((status, body))
    })
    .await
    .map_err(|_| PairingError::RemoteUnavailable)??;
    if status == StatusCode::TOO_MANY_REQUESTS {
        return Err(PairingError::TurnQuotaExceeded);
    }
    if !status.is_success() {
        return Err(PairingError::RemoteUnavailable);
    }
    serde_json::from_slice(&body).map_err(|_| PairingError::RemoteUnavailable)
}

async fn send_http<T>(
    io: T,
    req: Request<Body>,
) -> Result<axum::http::Response<hyper::body::Incoming>>
where
    T: hyper::rt::Read + hyper::rt::Write + Unpin + Send + 'static,
{
    let (mut sender, conn) = hyper::client::conn::http1::handshake(io)
        .await
        .map_err(|_| PairingError::RemoteUnavailable)?;
    tokio::spawn(async move {
        let _ = conn.await;
    });
    sender
        .ready()
        .await
        .map_err(|_| PairingError::RemoteUnavailable)?;
    sender
        .send_request(req)
        .await
        .map_err(|_| PairingError::RemoteUnavailable)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn post_json_times_out_when_server_stays_silent() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let addr = listener.local_addr().expect("addr");
        let accept = tokio::spawn(async move {
            let (_stream, _) = listener.accept().await.expect("accept");
            tokio::time::sleep(Duration::from_secs(2)).await;
        });
        let base = format!("http://{addr}");
        let res: Result<serde_json::Value> = post_json_with_timeout(
            &base,
            "/v1/signal/challenge",
            &serde_json::json!({}),
            Duration::from_millis(150),
        )
        .await;
        accept.abort();
        assert!(matches!(res, Err(PairingError::RemoteUnavailable)));
    }
}
