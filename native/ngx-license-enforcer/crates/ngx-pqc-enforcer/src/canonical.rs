//! Deterministic Canonical JSON (RFC 8785 safe subset), Strict Canonical Base64,
//! Crockford Base32 PIN checksum validation, and Opaque Quota Token codec.
//! 100% byte-for-byte parity with Phase 1 `license-server/domain/pqcCrypto.mjs`.

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use serde_json::Value;
use sha3::{Digest, Sha3_256};
use subtle::ConstantTimeEq;

use crate::EnforcerError;

const CROCKFORD_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

pub fn sha3_256_hex(input: &[u8]) -> String {
    let mut h = Sha3_256::new();
    h.update(input);
    hex::encode(h.finalize())
}

/// Strict canonical Base64 decoder (blocks non-canonical trailing bits and length mismatches).
pub fn decode_strict_base64(
    value: &str,
    expected_len: Option<usize>,
    field_name: &str,
) -> Result<Vec<u8>, EnforcerError> {
    if value.is_empty() || value.len() % 4 != 0 {
        return Err(EnforcerError::Crypto(format!(
            "{} is not canonical Base64.",
            field_name
        )));
    }
    if !value
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/' || b == b'=')
    {
        return Err(EnforcerError::Crypto(format!(
            "{} contains invalid Base64 characters.",
            field_name
        )));
    }
    let decoded = STANDARD
        .decode(value.as_bytes())
        .map_err(|_| EnforcerError::Crypto(format!("{} Base64 decode failed.", field_name)))?;
    // Reject non-canonical trailing padding bits (malleability defense)
    if STANDARD.encode(&decoded) != value {
        return Err(EnforcerError::Crypto(format!(
            "{} contains non-canonical Base64 padding.",
            field_name
        )));
    }
    if let Some(exp) = expected_len {
        if decoded.len() != exp {
            return Err(EnforcerError::Crypto(format!(
                "{} must be exactly {} bytes (got {}).",
                field_name,
                exp,
                decoded.len()
            )));
        }
    }
    Ok(decoded)
}

/// Deterministic canonical JSON serialization identical to JS `canonicalizeJson` in Phase 1.
pub fn canonicalize_json(value: &Value) -> Result<String, EnforcerError> {
    let mut out = String::new();
    write_canonical(value, &mut out, 0)?;
    Ok(out)
}

fn write_canonical(value: &Value, out: &mut String, depth: usize) -> Result<(), EnforcerError> {
    if depth > 64 {
        return Err(EnforcerError::Validation(
            "JSON nesting exceeds maximum canonical depth.".into(),
        ));
    }
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                out.push_str(&i.to_string());
            } else if let Some(u) = n.as_u64() {
                out.push_str(&u.to_string());
            } else if let Some(f) = n.as_f64() {
                if !f.is_finite() {
                    return Err(EnforcerError::Validation(
                        "Cannot canonically serialize NaN or Infinity.".into(),
                    ));
                }
                // Match JavaScript JSON.stringify for integer-valued floats up to Number.MAX_SAFE_INTEGER (2^53 - 1)
                if f.fract() == 0.0 && f.abs() <= 9007199254740991.0 {
                    out.push_str(&(f as i64).to_string());
                } else {
                    out.push_str(&serde_json::to_string(&f).map_err(|e| {
                        EnforcerError::Validation(format!("Float serialize error: {}", e))
                    })?);
                }
            } else {
                return Err(EnforcerError::Validation("Invalid JSON number.".into()));
            }
        }
        Value::String(s) => {
            let enc = serde_json::to_string(s)
                .map_err(|e| EnforcerError::Validation(format!("String serialize error: {}", e)))?;
            out.push_str(&enc);
        }
        Value::Array(arr) => {
            out.push('[');
            for (i, item) in arr.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_canonical(item, out, depth + 1)?;
            }
            out.push(']');
        }
        Value::Object(map) => {
            // Sort keys by UTF-16 code units to match JS Array.prototype.sort()
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            out.push('{');
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                let enc_key = serde_json::to_string(*k)
                    .map_err(|e| EnforcerError::Validation(format!("Key serialize error: {}", e)))?;
                out.push_str(&enc_key);
                out.push(':');
                write_canonical(&map[*k], out, depth + 1)?;
            }
            out.push('}');
        }
    }
    Ok(())
}

fn crc16_ccitt(s: &str) -> u16 {
    let mut crc: u16 = 0xffff;
    for unit in s.encode_utf16() {
        crc ^= unit << 8;
        for _ in 0..8 {
            if (crc & 0x8000) != 0 {
                crc = (crc << 1) ^ 0x1021;
            } else {
                crc <<= 1;
            }
        }
    }
    crc
}

fn encode_check_chars(body: &str) -> String {
    let crc = crc16_ccitt(body);
    let c0 = CROCKFORD_ALPHABET[((crc >> 11) & 31) as usize] as char;
    let c1 = CROCKFORD_ALPHABET[((crc >> 6) & 31) as usize] as char;
    let c2 = CROCKFORD_ALPHABET[((crc >> 1) & 31) as usize] as char;
    let c3 = CROCKFORD_ALPHABET[(((crc & 1) << 4) | ((crc >> 12) & 0x0f)) as usize] as char;
    format!("{}{}{}{}", c0, c1, c2, c3)
}

/// Validate human-friendly Crockford Base32 PIN (`NGX-LIC-...` or `NGX-TAG-...`).
pub fn validate_formatted_pin_key(
    raw_key: &str,
    expected_prefix: &str,
) -> Result<String, EnforcerError> {
    let norm: String = raw_key
        .trim()
        .to_ascii_uppercase()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    let prefix_dash = format!("{}-", expected_prefix);
    if !norm.starts_with(&prefix_dash) {
        return Err(EnforcerError::Validation(format!(
            "Key must start with \"{}\".",
            prefix_dash
        )));
    }
    let rest: String = norm[prefix_dash.len()..]
        .chars()
        .filter(|&c| c != '-')
        .map(|c| match c {
            'O' => '0',
            'I' | 'L' => '1',
            other => other,
        })
        .collect();
    if rest.len() != 28 {
        return Err(EnforcerError::Validation("Invalid key length.".into()));
    }
    if !rest.bytes().all(|b| CROCKFORD_ALPHABET.contains(&b)) {
        return Err(EnforcerError::Validation(
            "Key contains invalid Crockford Base32 characters.".into(),
        ));
    }
    let body = &rest[..24];
    let provided_check = &rest[24..28];
    let expected_check = encode_check_chars(&format!("{}:{}", expected_prefix, body));
    if !bool::from(
        provided_check
            .as_bytes()
            .ct_eq(expected_check.as_bytes()),
    ) {
        return Err(EnforcerError::Validation(
            "Key CRC-16 checksum verification failed.".into(),
        ));
    }
    let groups: Vec<&str> = rest
        .as_bytes()
        .chunks(4)
        .map(|chunk| std::str::from_utf8(chunk).unwrap_or(""))
        .collect();
    Ok(format!("{}-{}", expected_prefix, groups.join("-")))
}

/// Encode a signed tag-limit unlock grant bundle into `NGX-PQC-QUOTA-V2.<12-HEX>.<base64url>`.
pub fn encode_opaque_quota_token(bundle: &Value) -> Result<String, EnforcerError> {
    let canonical = canonicalize_json(bundle)?;
    let checksum = sha3_256_hex(canonical.as_bytes())[..12].to_ascii_uppercase();
    let body = URL_SAFE_NO_PAD.encode(canonical.as_bytes());
    Ok(format!("NGX-PQC-QUOTA-V2.{}.{}", checksum, body))
}

/// Decode and integrity-check an opaque `NGX-PQC-QUOTA-V2.<12-HEX>.<base64url>` token.
pub fn decode_opaque_quota_token(raw_token: &str) -> Result<Value, EnforcerError> {
    let trimmed: String = raw_token.chars().filter(|c| !c.is_whitespace()).collect();
    if trimmed.is_empty() {
        return Err(EnforcerError::Validation(
            "Quota unlock token is empty.".into(),
        ));
    }
    let parts: Vec<&str> = trimmed.split('.').collect();
    if parts.len() != 3 || parts[0] != "NGX-PQC-QUOTA-V2" {
        return Err(EnforcerError::Validation(
            "Unrecognized quota unlock token prefix or format.".into(),
        ));
    }
    let provided_checksum = parts[1];
    let body = parts[2];
    if provided_checksum.len() != 12
        || !provided_checksum
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'A'..=b'F'))
    {
        return Err(EnforcerError::Validation(
            "Quota token checksum format is invalid.".into(),
        ));
    }
    if body.is_empty()
        || !body
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(EnforcerError::Validation(
            "Quota token body contains invalid base64url characters.".into(),
        ));
    }
    let json_bytes = URL_SAFE_NO_PAD
        .decode(body.as_bytes())
        .map_err(|_| EnforcerError::Validation("Quota token base64url decode failed.".into()))?;
    let expected_checksum = sha3_256_hex(&json_bytes)[..12].to_ascii_uppercase();
    if !bool::from(
        provided_checksum
            .as_bytes()
            .ct_eq(expected_checksum.as_bytes()),
    ) {
        return Err(EnforcerError::Crypto(
            "Quota token integrity checksum mismatch.".into(),
        ));
    }
    serde_json::from_slice(&json_bytes)
        .map_err(|_| EnforcerError::Validation("Quota token JSON payload is malformed.".into()))
}

/// Strict RFC-3339 / ISO-8601 UTC timestamp parser returning Unix milliseconds.
/// Rejects malformed dates, invalid leap days, or missing timezone offsets (fail-closed).
pub fn parse_iso8601_utc_ms(raw: &str) -> Result<i64, EnforcerError> {
    let s = raw.trim();
    if s.len() < 20 || s.len() > 40 {
        return Err(EnforcerError::Validation(format!(
            "Invalid ISO-8601 timestamp \"{}\".",
            raw
        )));
    }
    let b = s.as_bytes();
    if b[4] != b'-' || b[7] != b'-' || (b[10] != b'T' && b[10] != b't') || b[13] != b':' || b[16] != b':' {
        return Err(EnforcerError::Validation(format!(
            "Malformed ISO-8601 timestamp \"{}\".",
            raw
        )));
    }
    let parse_num = |slice: &str| -> Result<i64, EnforcerError> {
        if !slice.bytes().all(|c| c.is_ascii_digit()) {
            return Err(EnforcerError::Validation(format!(
                "Non-digit in ISO-8601 timestamp \"{}\".",
                raw
            )));
        }
        slice
            .parse::<i64>()
            .map_err(|_| EnforcerError::Validation(format!("Invalid ISO-8601 number in \"{}\".", raw)))
    };

    let year = parse_num(&s[0..4])?;
    let month = parse_num(&s[5..7])?;
    let day = parse_num(&s[8..10])?;
    let hour = parse_num(&s[11..13])?;
    let minute = parse_num(&s[14..16])?;
    let second = parse_num(&s[17..19])?;

    if !(1970..=9999).contains(&year)
        || !(1..=12).contains(&month)
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&minute)
        || !(0..=59).contains(&second)
    {
        return Err(EnforcerError::Validation(format!(
            "Out-of-range ISO-8601 date/time in \"{}\".",
            raw
        )));
    }
    let is_leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if is_leap { 29 } else { 28 },
        _ => 0,
    };
    if !(1..=max_day).contains(&day) {
        return Err(EnforcerError::Validation(format!(
            "Invalid calendar day in ISO-8601 timestamp \"{}\".",
            raw
        )));
    }

    let mut rest = &s[19..];
    let mut millis: i64 = 0;
    if let Some(after_dot) = rest.strip_prefix('.') {
        let frac_len = after_dot
            .bytes()
            .take_while(|c| c.is_ascii_digit())
            .count();
        if frac_len == 0 || frac_len > 9 {
            return Err(EnforcerError::Validation(format!(
                "Invalid fractional seconds in \"{}\".",
                raw
            )));
        }
        let frac_str = &after_dot[..frac_len];
        let mut padded = frac_str.to_string();
        while padded.len() < 3 {
            padded.push('0');
        }
        millis = parse_num(&padded[..3])?;
        rest = &after_dot[frac_len..];
    }

    let tz_offset_ms: i64 = if rest == "Z" || rest == "z" {
        0
    } else if rest.len() == 6 && (rest.starts_with('+') || rest.starts_with('-')) && rest.as_bytes()[3] == b':' {
        let sign: i64 = if rest.starts_with('+') { 1 } else { -1 };
        let tz_h = parse_num(&rest[1..3])?;
        let tz_m = parse_num(&rest[4..6])?;
        if !(0..=23).contains(&tz_h) || !(0..=59).contains(&tz_m) {
            return Err(EnforcerError::Validation(format!(
                "Invalid timezone offset in \"{}\".",
                raw
            )));
        }
        sign * ((tz_h * 60 + tz_m) * 60 * 1000)
    } else {
        return Err(EnforcerError::Validation(format!(
            "Missing or invalid timezone suffix in ISO-8601 timestamp \"{}\".",
            raw
        )));
    };

    // Howard Hinnant days_from_civil (exact proleptic Gregorian days since 1970-01-01)
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let m_adj = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * m_adj + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;

    let secs = days
        .checked_mul(86_400)
        .and_then(|d| d.checked_add(hour * 3600 + minute * 60 + second))
        .ok_or_else(|| EnforcerError::Validation("Timestamp overflow.".into()))?;
    let total_ms = secs
        .checked_mul(1000)
        .and_then(|m| m.checked_add(millis))
        .and_then(|m| m.checked_sub(tz_offset_ms))
        .ok_or_else(|| EnforcerError::Validation("Timestamp ms overflow.".into()))?;
    Ok(total_ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn iso8601_parser_handles_utc_and_offsets_and_rejects_bad() {
        assert_eq!(parse_iso8601_utc_ms("1970-01-01T00:00:00Z").unwrap(), 0);
        assert_eq!(
            parse_iso8601_utc_ms("2026-12-24T12:30:45.123Z").unwrap(),
            1798115445123
        );
        assert_eq!(
            parse_iso8601_utc_ms("2026-12-24T18:30:45.123+06:00").unwrap(),
            1798115445123
        );
        assert!(parse_iso8601_utc_ms("2026-02-29T00:00:00Z").is_err()); // 2026 is not leap
        assert!(parse_iso8601_utc_ms("2024-02-29T00:00:00Z").is_ok()); // 2024 is leap
        assert!(parse_iso8601_utc_ms("not-a-date").is_err());
        assert!(parse_iso8601_utc_ms("2026-12-24T12:00:00").is_err()); // missing TZ
    }
}
