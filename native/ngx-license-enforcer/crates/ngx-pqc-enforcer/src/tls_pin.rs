//! Compiled Rust TLS 1.3/1.2 HTTPS Client with Strict X.509 SPKI SHA-256 Pinning.
//!
//! Hardened against:
//! - MITM / Rogue-CA attacks: enforces SHA-256 SPKI pin match in constant time
//! - Unverified intermediate cert spoofing: when `require_webpki == false`, pins match
//!   STRICTLY against `end_entity` (leaf) ONLY + checks leaf certificate validity timestamps!
//! - Embedded pin bypass: when compiled with `NGX_TLS_SPKI_PINS`, caller cannot substitute pins
//! - HTTP/1.1 CRLF injection / request smuggling: strict method allowlist & control-char rejection
//! - Chunked decoder `usize` overflow / OOM DoS & silent TLS truncation (`Content-Length` verified)
//! - Bracketed IPv6 hosts & dual-stack fallback across all resolved socket addresses

use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, TcpStream, ToSocketAddrs};
use std::sync::Arc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
#[allow(deprecated)]
use rustls::crypto::ring::default_provider;
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::{
    ClientConfig, ClientConnection, DigitallySignedStruct, Error as TlsError, RootCertStore,
    SignatureScheme, StreamOwned,
};
use rustls_pki_types::{CertificateDer, ServerName, UnixTime};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use x509_parser::prelude::FromDer;
use x509_parser::time::ASN1Time;

use crate::embedded_keys::embedded_tls_spki_pins;
use crate::EnforcerError;

const MAX_RESP_BYTES: usize = 2 * 1024 * 1024;
const ALLOWED_HTTP_METHODS: [&str; 6] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"];

/// Extract the SHA-256 digest of a DER X.509 certificate's `SubjectPublicKeyInfo`.
pub fn compute_cert_spki_sha256(cert_der: &[u8]) -> Result<[u8; 32], EnforcerError> {
    let (_, cert) = x509_parser::certificate::X509Certificate::from_der(cert_der)
        .map_err(|_| EnforcerError::Tls("Failed to parse X.509 server certificate DER.".into()))?;
    let spki_der = cert.public_key().raw;
    let digest = Sha256::digest(spki_der);
    let mut out = [0u8; 32];
    out.copy_from_slice(&digest);
    Ok(out)
}

/// Format a 32-byte SPKI SHA-256 hash as standard `sha256/<base64>`.
pub fn format_spki_pin(hash: &[u8; 32]) -> String {
    format!("sha256/{}", STANDARD.encode(hash))
}

/// Parse either `sha256/<base64>` or 64-char hex SHA-256 pin into 32 raw bytes.
pub fn parse_spki_pin(pin: &str) -> Result<[u8; 32], EnforcerError> {
    let trimmed = pin.trim();
    if let Some(b64) = trimmed.strip_prefix("sha256/") {
        let bytes = STANDARD
            .decode(b64.as_bytes())
            .map_err(|_| EnforcerError::Validation(format!("Invalid SPKI base64 pin: {}", pin)))?;
        if bytes.len() != 32 {
            return Err(EnforcerError::Validation(
                "SPKI SHA-256 pin must decode to 32 bytes.".into(),
            ));
        }
        let mut out = [0u8; 32];
        out.copy_from_slice(&bytes);
        return Ok(out);
    }
    if trimmed.len() == 64 {
        let bytes = hex::decode(trimmed)
            .map_err(|_| EnforcerError::Validation(format!("Invalid SPKI hex pin: {}", pin)))?;
        let mut out = [0u8; 32];
        out.copy_from_slice(&bytes);
        return Ok(out);
    }
    Err(EnforcerError::Validation(format!(
        "Unrecognized SPKI pin format (expected sha256/<base64> or 64-hex): {}",
        pin
    )))
}

#[derive(Debug)]
struct SpkiPinnedVerifier {
    allowed_pins: Vec<[u8; 32]>,
    require_webpki: bool,
    webpki_verifier: Option<Arc<dyn ServerCertVerifier>>,
    provider: Arc<CryptoProvider>,
}

impl SpkiPinnedVerifier {
    fn new(pins: Vec<[u8; 32]>, require_webpki: bool) -> Result<Self, EnforcerError> {
        if pins.is_empty() {
            return Err(EnforcerError::Tls(
                "At least one TLS SPKI pin is required (fail-closed).".into(),
            ));
        }
        #[allow(deprecated)]
        let provider = Arc::new(default_provider());
        let webpki_verifier = if require_webpki {
            let mut roots = RootCertStore::empty();
            roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            let v = rustls::client::WebPkiServerVerifier::builder_with_provider(
                Arc::new(roots),
                provider.clone(),
            )
            .build()
            .map_err(|e| EnforcerError::Tls(format!("WebPKI verifier init failed: {}", e)))?;
            Some(v as Arc<dyn ServerCertVerifier>)
        } else {
            None
        };
        Ok(Self {
            allowed_pins: pins,
            require_webpki,
            webpki_verifier,
            provider,
        })
    }
}

impl ServerCertVerifier for SpkiPinnedVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, TlsError> {
        if self.require_webpki {
            if let Some(ref webpki) = self.webpki_verifier {
                webpki.verify_server_cert(
                    end_entity,
                    intermediates,
                    server_name,
                    ocsp_response,
                    now,
                )?;
            }
        } else {
            // Even in direct leaf-pin mode (self-signed/private plant CA), enforce leaf validity window!
            let (_, leaf_cert) =
                x509_parser::certificate::X509Certificate::from_der(end_entity.as_ref()).map_err(
                    |_| TlsError::InvalidCertificate(rustls::CertificateError::BadEncoding),
                )?;
            let now_secs = i64::try_from(now.as_secs())
                .map_err(|_| TlsError::InvalidCertificate(rustls::CertificateError::Expired))?;
            let asn1_now = ASN1Time::from_timestamp(now_secs)
                .map_err(|_| TlsError::InvalidCertificate(rustls::CertificateError::Expired))?;
            if !leaf_cert.validity().is_valid_at(asn1_now) {
                return Err(TlsError::InvalidCertificate(
                    rustls::CertificateError::Expired,
                ));
            }
        }

        // Compute leaf SPKI SHA-256 and check constant-time pin match
        let leaf_spki = compute_cert_spki_sha256(end_entity.as_ref())
            .map_err(|_| TlsError::InvalidCertificate(rustls::CertificateError::BadEncoding))?;

        let mut matched = false;
        for pin in &self.allowed_pins {
            if bool::from(leaf_spki.ct_eq(pin)) {
                matched = true;
            }
        }

        // CRITICAL SECURITY INVARIANT:
        // Only allow intermediate SPKI pin matching when `self.require_webpki == true`
        // (after WebPKI has cryptographically verified the chain from end_entity -> intermediate!).
        // When `require_webpki == false`, NEVER trust peer-supplied unverified intermediates!
        if !matched && self.require_webpki {
            for inter in intermediates {
                if let Ok(inter_spki) = compute_cert_spki_sha256(inter.as_ref()) {
                    for pin in &self.allowed_pins {
                        if bool::from(inter_spki.ct_eq(pin)) {
                            matched = true;
                        }
                    }
                }
            }
        }

        if !matched {
            return Err(TlsError::InvalidCertificate(
                rustls::CertificateError::Other(rustls::OtherError(Arc::new(std::io::Error::new(
                    std::io::ErrorKind::PermissionDenied,
                    format!(
                        "TLS SPKI pin mismatch (server SPKI = {})",
                        format_spki_pin(&leaf_spki)
                    ),
                )))),
            ));
        }

        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, TlsError> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.provider.signature_verification_algorithms,
        )
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PinnedHttpResponse {
    pub status: u16,
    pub body: String,
    pub peer_spki_pin: String,
}

fn parse_https_url(https_url: &str) -> Result<(String, u16, String, String), EnforcerError> {
    if https_url.len() > 4096
        || https_url
            .bytes()
            .any(|b| b <= 0x20 || b == 0x7f || b == b'#')
    {
        return Err(EnforcerError::Tls(
            "URL contains forbidden whitespace, control characters, or fragment.".into(),
        ));
    }
    let rest = https_url
        .strip_prefix("https://")
        .ok_or_else(|| EnforcerError::Tls("Pinned client requires https:// URL.".into()))?;
    let (host_port, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    if host_port.is_empty() || host_port.contains('@') {
        return Err(EnforcerError::Tls("Invalid HTTPS authority / userinfo forbidden.".into()));
    }

    let (host, port) = if let Some(after_open) = host_port.strip_prefix('[') {
        let close_idx = after_open
            .find(']')
            .ok_or_else(|| EnforcerError::Tls("Malformed bracketed IPv6 host.".into()))?;
        let ipv6_host = &after_open[..close_idx];
        let tail = &after_open[close_idx + 1..];
        let port = if tail.is_empty() {
            443u16
        } else if let Some(port_str) = tail.strip_prefix(':') {
            port_str
                .parse::<u16>()
                .map_err(|_| EnforcerError::Tls("Invalid IPv6 HTTPS port.".into()))?
        } else {
            return Err(EnforcerError::Tls("Invalid trailing characters after IPv6 host.".into()));
        };
        (ipv6_host.to_string(), port)
    } else if let Some(colon_idx) = host_port.rfind(':') {
        let p = host_port[colon_idx + 1..]
            .parse::<u16>()
            .map_err(|_| EnforcerError::Tls("Invalid HTTPS port.".into()))?;
        (host_port[..colon_idx].to_string(), p)
    } else {
        (host_port.to_string(), 443u16)
    };

    if host.is_empty() {
        return Err(EnforcerError::Tls("HTTPS host cannot be empty.".into()));
    }
    Ok((host, port, host_port.to_string(), path.to_string()))
}

fn is_blocked_ipv4(ip: Ipv4Addr, allow_explicit_loopback: bool) -> bool {
    let o = ip.octets();
    if o[0] == 0 {
        return true; // 0.0.0.0/8 unspecified
    }
    if o[0] == 127 && !allow_explicit_loopback {
        return true; // 127.0.0.0/8 loopback (blocked unless explicitly requested)
    }
    if o[0] == 169 && o[1] == 254 {
        return true; // 169.254.0.0/16 link-local & cloud IMDS
    }
    if o[0] == 100 && (o[1] & 0xc0) == 64 {
        return true; // 100.64.0.0/10 CGNAT & Alibaba IMDS
    }
    if o[0] >= 224 {
        return true; // Multicast & reserved
    }
    false
}

fn is_blocked_ipv6(ip: Ipv6Addr, allow_explicit_loopback: bool) -> bool {
    if ip.is_unspecified() || ip.is_multicast() {
        return true;
    }
    if ip.is_loopback() && !allow_explicit_loopback {
        return true;
    }
    let segs = ip.segments();
    if (segs[0] & 0xffc0) == 0xfe80 {
        return true; // fe80::/10 link-local
    }
    if (segs[0] & 0xfe00) == 0xfc00 {
        return true; // fc00::/7 ULA (includes fd00:ec2::254)
    }
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_blocked_ipv4(v4, allow_explicit_loopback);
    }
    if (segs[0] == 0 && segs[1] == 0 && segs[2] == 0 && segs[3] == 0 && segs[4] == 0xffff && segs[5] == 0)
        || (segs[0] == 0x0064 && segs[1] == 0xff9b && segs[2] == 0 && segs[3] == 0 && segs[4] == 0 && segs[5] == 0)
    {
        let v4 = Ipv4Addr::new(
            (segs[6] >> 8) as u8,
            (segs[6] & 0xff) as u8,
            (segs[7] >> 8) as u8,
            (segs[7] & 0xff) as u8,
        );
        return is_blocked_ipv4(v4, allow_explicit_loopback);
    }
    false
}

fn is_blocked_ssrf_ip(ip: IpAddr, allow_explicit_loopback: bool) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4, allow_explicit_loopback),
        IpAddr::V6(v6) => is_blocked_ipv6(v6, allow_explicit_loopback),
    }
}

/// Perform an HTTPS JSON request with strict compiled-in/explicit TLS SPKI pinning.
pub fn pinned_https_request(
    method: &str,
    https_url: &str,
    body_json: Option<&str>,
    explicit_pins: &[String],
    require_webpki: bool,
    timeout_ms: u64,
) -> Result<PinnedHttpResponse, EnforcerError> {
    let method_upper = method.trim().to_ascii_uppercase();
    if !ALLOWED_HTTP_METHODS.contains(&method_upper.as_str()) {
        return Err(EnforcerError::Tls(format!(
            "Unsupported HTTP method \"{}\".",
            method
        )));
    }

    let (host, port, host_header, path) = parse_https_url(https_url)?;

    let embedded_pins = embedded_tls_spki_pins();
    let parsed_pins = if !embedded_pins.is_empty() {
        // Production compile-time pins CANNOT be bypassed by caller-supplied pins!
        let mut parsed_embedded = Vec::with_capacity(embedded_pins.len());
        for p in &embedded_pins {
            parsed_embedded.push(parse_spki_pin(p)?);
        }
        if explicit_pins.is_empty() {
            parsed_embedded
        } else {
            let mut narrowed = Vec::new();
            for p in explicit_pins {
                let candidate = parse_spki_pin(p)?;
                if parsed_embedded
                    .iter()
                    .any(|ep| bool::from(ep.ct_eq(&candidate)))
                {
                    narrowed.push(candidate);
                } else {
                    return Err(EnforcerError::Tls(
                        "Caller-supplied TLS SPKI pin is not present in compile-time embedded pins.".into(),
                    ));
                }
            }
            narrowed
        }
    } else {
        let mut out = Vec::with_capacity(explicit_pins.len());
        for p in explicit_pins {
            out.push(parse_spki_pin(p)?);
        }
        out
    };

    let verifier = Arc::new(SpkiPinnedVerifier::new(parsed_pins, require_webpki)?);
    #[allow(deprecated)]
    let config = ClientConfig::builder_with_provider(Arc::new(default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|e| EnforcerError::Tls(format!("TLS protocol init failed: {}", e)))?
        .dangerous()
        .with_custom_certificate_verifier(verifier)
        .with_no_client_auth();

    let server_name = ServerName::try_from(host.clone())
        .map_err(|_| EnforcerError::Tls(format!("Invalid TLS server name \"{}\".", host)))?;

    let timeout = Duration::from_millis(timeout_ms.clamp(500, 60_000));
    let host_is_explicit_loopback = host.eq_ignore_ascii_case("localhost")
        || host == "127.0.0.1"
        || host == "::1"
        || host == "[::1]";
    let raw_addrs: Vec<_> = (host.as_str(), port)
        .to_socket_addrs()
        .map_err(|e| EnforcerError::Tls(format!("DNS resolve failed: {}", e)))?
        .collect();
    if raw_addrs.is_empty() {
        return Err(EnforcerError::Tls("No resolved socket address.".into()));
    }

    // Strict SSRF IP filter on EVERY resolved SocketAddr before TcpStream::connect_timeout
    let mut addrs = Vec::with_capacity(raw_addrs.len());
    for addr in raw_addrs {
        if is_blocked_ssrf_ip(addr.ip(), host_is_explicit_loopback) {
            return Err(EnforcerError::Validation(format!(
                "SSRF_BLOCKED: Resolved IP address \"{}\" is blocked by TLS client security policy.",
                addr.ip()
            )));
        }
        addrs.push(addr);
    }

    // Try all resolved addresses (dual-stack IPv6/IPv4 resilience)
    let mut tcp_opt = None;
    let mut last_err = None;
    for addr in addrs {
        match TcpStream::connect_timeout(&addr, timeout) {
            Ok(s) => {
                tcp_opt = Some(s);
                break;
            }
            Err(e) => last_err = Some(e),
        }
    }
    let tcp = tcp_opt.ok_or_else(|| {
        EnforcerError::Tls(format!(
            "TCP connect failed: {}",
            last_err
                .map(|e| e.to_string())
                .unwrap_or_else(|| "unreachable".into())
        ))
    })?;
    let _ = tcp.set_read_timeout(Some(timeout));
    let _ = tcp.set_write_timeout(Some(timeout));

    let conn = ClientConnection::new(Arc::new(config), server_name)
        .map_err(|e| EnforcerError::Tls(format!("TLS client init failed: {}", e)))?;
    let mut stream = StreamOwned::new(conn, tcp);

    let body_bytes = body_json.unwrap_or("").as_bytes();
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host_header}\r\nUser-Agent: NGX-SCADA-Enforcer/2.0\r\nAccept: application/json\r\nContent-Type: application/json\r\nContent-Length: {len}\r\nConnection: close\r\n\r\n",
        method = method_upper,
        path = path,
        host_header = host_header,
        len = body_bytes.len()
    );

    stream
        .write_all(req.as_bytes())
        .map_err(|e| EnforcerError::Tls(format!("TLS write failed: {}", e)))?;
    if !body_bytes.is_empty() {
        stream
            .write_all(body_bytes)
            .map_err(|e| EnforcerError::Tls(format!("TLS body write failed: {}", e)))?;
    }
    stream
        .flush()
        .map_err(|e| EnforcerError::Tls(format!("TLS flush failed: {}", e)))?;

    let mut resp_bytes = Vec::new();
    let mut chunk = [0u8; 4096];
    let mut saw_unexpected_eof = false;
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if resp_bytes.len().saturating_add(n) > MAX_RESP_BYTES {
                    return Err(EnforcerError::Tls("HTTPS response exceeded 2MB cap.".into()));
                }
                resp_bytes.extend_from_slice(&chunk[..n]);
            }
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                saw_unexpected_eof = true;
                break;
            }
            Err(e) => return Err(EnforcerError::Tls(format!("TLS read failed: {}", e))),
        }
    }

    let peer_spki_pin = stream
        .conn
        .peer_certificates()
        .and_then(|certs| certs.first())
        .and_then(|leaf| compute_cert_spki_sha256(leaf.as_ref()).ok())
        .map(|h| format_spki_pin(&h))
        .unwrap_or_default();

    let sep = resp_bytes
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| {
            EnforcerError::Tls("Malformed HTTP response (no header terminator).".into())
        })?;
    let header_str = std::str::from_utf8(&resp_bytes[..sep])
        .map_err(|_| EnforcerError::Tls("Non-UTF8 HTTP response headers.".into()))?;
    let status_line = header_str.lines().next().unwrap_or("");
    let status: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| EnforcerError::Tls("Invalid HTTP status line.".into()))?;

    let raw_body = &resp_bytes[sep + 4..];
    let mut content_length: Option<usize> = None;
    let mut is_chunked = false;
    for line in header_str.lines().skip(1) {
        if let Some((k, v)) = line.split_once(':') {
            let kl = k.trim().to_ascii_lowercase();
            let vl = v.trim();
            if kl == "transfer-encoding" && vl.to_ascii_lowercase().contains("chunked") {
                is_chunked = true;
            } else if kl == "content-length" {
                let parsed = vl.parse::<usize>().map_err(|_| {
                    EnforcerError::Tls("Malformed Content-Length header.".into())
                })?;
                if content_length.is_some() && content_length != Some(parsed) {
                    return Err(EnforcerError::Tls(
                        "Conflicting Content-Length headers.".into(),
                    ));
                }
                content_length = Some(parsed);
            }
        }
    }

    let body_vec = if is_chunked {
        decode_chunked_body(raw_body)?
    } else {
        if let Some(expected_len) = content_length {
            if raw_body.len() != expected_len {
                return Err(EnforcerError::Tls(format!(
                    "Truncated or mismatched HTTPS response body (expected {} bytes, got {}).",
                    expected_len,
                    raw_body.len()
                )));
            }
        } else if saw_unexpected_eof {
            return Err(EnforcerError::Tls(
                "Unexpected TLS EOF without close_notify or Content-Length.".into(),
            ));
        }
        raw_body.to_vec()
    };

    let body = String::from_utf8(body_vec)
        .map_err(|_| EnforcerError::Tls("Non-UTF8 HTTP response body.".into()))?;

    Ok(PinnedHttpResponse {
        status,
        body,
        peer_spki_pin,
    })
}

fn decode_chunked_body(mut input: &[u8]) -> Result<Vec<u8>, EnforcerError> {
    let mut out = Vec::new();
    loop {
        let pos = input
            .windows(2)
            .position(|w| w == b"\r\n")
            .ok_or_else(|| EnforcerError::Tls("Malformed chunked HTTP response.".into()))?;
        let size_hex = std::str::from_utf8(&input[..pos])
            .map_err(|_| EnforcerError::Tls("Invalid chunk size.".into()))?
            .split(';')
            .next()
            .unwrap_or("")
            .trim();
        let size = usize::from_str_radix(size_hex, 16)
            .map_err(|_| EnforcerError::Tls("Invalid chunk hex size.".into()))?;
        input = &input[pos + 2..];
        if size == 0 {
            break;
        }
        let needed = size
            .checked_add(2)
            .ok_or_else(|| EnforcerError::Tls("Chunk size overflow.".into()))?;
        if input.len() < needed {
            return Err(EnforcerError::Tls("Truncated HTTP chunk.".into()));
        }
        if &input[size..needed] != b"\r\n" {
            return Err(EnforcerError::Tls(
                "Missing CRLF terminator after HTTP chunk.".into(),
            ));
        }
        if out.len().saturating_add(size) > MAX_RESP_BYTES {
            return Err(EnforcerError::Tls("Chunked HTTP response exceeded 2MB cap.".into()));
        }
        out.extend_from_slice(&input[..size]);
        input = &input[needed..];
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_parser_blocks_crlf_and_parses_ipv6() {
        assert!(parse_https_url("https://host.com/a\r\nX-Injected: 1").is_err());
        assert!(parse_https_url("https://user@host.com/api").is_err());
        assert!(parse_https_url("http://host.com/api").is_err());
        let (h, p, hdr, path) = parse_https_url("https://[::1]:8443/api/v1/activate").unwrap();
        assert_eq!(h, "::1");
        assert_eq!(p, 8443);
        assert_eq!(hdr, "[::1]:8443");
        assert_eq!(path, "/api/v1/activate");
    }

    #[test]
    fn chunked_decoder_rejects_usize_overflow_without_panic() {
        let evil = b"ffffffffffffffff\r\nhello\r\n0\r\n\r\n";
        assert!(decode_chunked_body(evil).is_err());
        let good = b"5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
        assert_eq!(decode_chunked_body(good).unwrap(), b"hello world");
    }
}
