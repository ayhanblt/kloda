use crate::error::{PairingError, Result};
use crate::key::Spki;
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_128_GCM},
    digest, hkdf,
    rand::{SecureRandom, SystemRandom},
};
use rustls::{sign::SigningKey, SignatureScheme};
use std::sync::Arc;

struct KeyLen16;
impl hkdf::KeyType for KeyLen16 {
    fn len(&self) -> usize {
        16
    }
}

pub(crate) fn pair_tag(sid: &[u8; 16], pc_fp: &[u8; 32], phone_fp: &[u8; 32]) -> String {
    let mut ctx = digest::Context::new(&digest::SHA256);
    ctx.update(b"kloda-remote-v1");
    ctx.update(sid);
    ctx.update(pc_fp);
    ctx.update(phone_fp);
    crate::qr_base64::encode(ctx.finish().as_ref())
}

pub(crate) fn random_session_id() -> Result<String> {
    let mut id = [0u8; 16];
    SystemRandom::new()
        .fill(&mut id)
        .map_err(|_| PairingError::IdentityUnavailable)?;
    Ok(crate::qr_base64::encode(&id))
}

fn derive_sdp_key(sid: &[u8; 16], pc_fp: &[u8; 32], phone_fp: &[u8; 32]) -> Result<LessSafeKey> {
    let mut ikm = [0u8; 80];
    ikm[..16].copy_from_slice(sid);
    ikm[16..48].copy_from_slice(pc_fp);
    ikm[48..80].copy_from_slice(phone_fp);
    let salt = hkdf::Salt::new(hkdf::HKDF_SHA256, b"kloda-sdp-aead-v1");
    let prk = salt.extract(&ikm);
    let okm = prk
        .expand(&[b"aes-128-gcm"], KeyLen16)
        .map_err(|_| PairingError::IdentityUnavailable)?;
    let mut raw = [0u8; 16];
    okm.fill(&mut raw)
        .map_err(|_| PairingError::IdentityUnavailable)?;
    let unbound =
        UnboundKey::new(&AES_128_GCM, &raw).map_err(|_| PairingError::IdentityUnavailable)?;
    Ok(LessSafeKey::new(unbound))
}

pub(crate) fn seal_sdp(
    sid: &[u8; 16],
    pc_fp: &[u8; 32],
    phone_fp: &[u8; 32],
    session_id: &str,
    plaintext: &[u8],
) -> Result<String> {
    let key = derive_sdp_key(sid, pc_fp, phone_fp)?;
    let mut nonce_bytes = [0u8; 12];
    SystemRandom::new()
        .fill(&mut nonce_bytes)
        .map_err(|_| PairingError::IdentityUnavailable)?;
    let mut buf = Vec::with_capacity(12 + plaintext.len() + 16);
    buf.extend_from_slice(&nonce_bytes);
    buf.extend_from_slice(plaintext);
    let mut in_out = buf.split_off(12);
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce_bytes),
        Aad::from(session_id.as_bytes()),
        &mut in_out,
    )
    .map_err(|_| PairingError::IdentityUnavailable)?;
    buf.extend_from_slice(&in_out);
    Ok(crate::qr_base64::encode(&buf))
}

pub(crate) fn open_sdp(
    sid: &[u8; 16],
    pc_fp: &[u8; 32],
    phone_fp: &[u8; 32],
    session_id: &str,
    payload_b64: &str,
) -> Result<Vec<u8>> {
    if payload_b64.is_empty() || payload_b64.len() > 24_576 {
        return Err(PairingError::TlsRejected);
    }
    let mut raw = vec![0u8; payload_b64.len() / 4 * 3 + 3];
    let len = crate::qr_base64::decode_into(payload_b64, &mut raw)
        .map_err(|_| PairingError::TlsRejected)?;
    raw.truncate(len);
    if raw.len() < 12 + 16 {
        return Err(PairingError::TlsRejected);
    }
    let nonce_bytes: [u8; 12] = raw[..12]
        .try_into()
        .map_err(|_| PairingError::TlsRejected)?;
    let key = derive_sdp_key(sid, pc_fp, phone_fp)?;
    let plain = key
        .open_in_place(
            Nonce::assume_unique_for_key(nonce_bytes),
            Aad::from(session_id.as_bytes()),
            &mut raw[12..],
        )
        .map_err(|_| PairingError::TlsRejected)?;
    Ok(plain.to_vec())
}

pub(crate) fn sign_signal_request(
    signing_key: &Arc<dyn SigningKey>,
    action: &str,
    pair_tag: &str,
    role: &str,
    nonce: &str,
    action_body: &str,
) -> Result<String> {
    let body_hash = digest::digest(&digest::SHA256, action_body.as_bytes());
    let body_hash_b64 = crate::qr_base64::encode(body_hash.as_ref());
    let canonical =
        format!("kloda-signal-auth-v1\n{action}\n{pair_tag}\n{role}\n{nonce}\n{body_hash_b64}");
    let signer = signing_key
        .choose_scheme(&[SignatureScheme::ECDSA_NISTP256_SHA256])
        .ok_or(PairingError::IdentityUnavailable)?;
    let sig = signer
        .sign(canonical.as_bytes())
        .map_err(|_| PairingError::IdentityUnavailable)?;
    Ok(crate::qr_base64::encode(&sig))
}

pub(crate) fn spki_b64(spki: &Spki) -> String {
    crate::qr_base64::encode(spki.as_bytes())
}
