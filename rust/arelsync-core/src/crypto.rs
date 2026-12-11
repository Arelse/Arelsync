use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Key, Nonce,
};
use pbkdf2::pbkdf2_hmac;
use rand::{rngs::OsRng, RngCore};
use sha2::Sha256;

const KEY_LEN: usize = 32;
const NONCE_LEN: usize = 12;
const TAG_LEN: usize = 16;
const ITERATIONS: u32 = 120_000;

#[derive(Debug, PartialEq, Eq)]
pub enum CryptoError {
    Malformed,
    Decrypt,
}

pub struct Key32([u8; KEY_LEN]);

impl Drop for Key32 {
    fn drop(&mut self) {
        self.0.fill(0);
    }
}

impl Key32 {
    pub fn random() -> Self {
        let mut k = [0u8; KEY_LEN];
        OsRng.fill_bytes(&mut k);
        Key32(k)
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, CryptoError> {
        let arr: [u8; KEY_LEN] = bytes.try_into().map_err(|_| CryptoError::Malformed)?;
        Ok(Key32(arr))
    }

    pub fn derive(secret: &str, salt: &[u8], purpose: &str) -> Self {
        let mut ctx = salt.to_vec();
        ctx.extend_from_slice(purpose.as_bytes());
        let mut out = [0u8; KEY_LEN];
        pbkdf2_hmac::<Sha256>(secret.as_bytes(), &ctx, ITERATIONS, &mut out);
        Key32(out)
    }

    pub fn as_bytes(&self) -> &[u8; KEY_LEN] {
        &self.0
    }

    // Output layout: nonce (12 bytes) || ciphertext || tag (16 bytes).
    pub fn seal(&self, plaintext: &[u8]) -> Vec<u8> {
        let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&self.0));
        let mut nonce = [0u8; NONCE_LEN];
        OsRng.fill_bytes(&mut nonce);
        let ct = cipher
            .encrypt(Nonce::from_slice(&nonce), plaintext)
            .expect("AES-GCM encryption of in-memory data does not fail");
        let mut out = Vec::with_capacity(NONCE_LEN + ct.len());
        out.extend_from_slice(&nonce);
        out.extend_from_slice(&ct);
        out
    }

    pub fn open(&self, blob: &[u8]) -> Result<Vec<u8>, CryptoError> {
        if blob.len() < NONCE_LEN + TAG_LEN {
            return Err(CryptoError::Malformed);
        }
        let (nonce, ct) = blob.split_at(NONCE_LEN);
        let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&self.0));
        cipher
            .decrypt(Nonce::from_slice(nonce), ct)
            .map_err(|_| CryptoError::Decrypt)
    }
}

// The master key encrypts the Safe's files. It is stored only wrapped
// (encrypted) under keys derived from the primary and recovery passwords.
pub fn wrap_master(master: &Key32, secret: &str, salt: &[u8], purpose: &str) -> Vec<u8> {
    Key32::derive(secret, salt, purpose).seal(master.as_bytes())
}

pub fn unwrap_master(wrapped: &[u8], secret: &str, salt: &[u8], purpose: &str) -> Result<Key32, CryptoError> {
    let kek = Key32::derive(secret, salt, purpose);
    Key32::from_bytes(&kek.open(wrapped)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SALT: &[u8] = b"test-salt-0123456";

    #[test]
    fn seal_then_open_returns_original() {
        let k = Key32::random();
        let blob = k.seal(b"photo bytes");
        assert_eq!(k.open(&blob).unwrap(), b"photo bytes");
    }

    #[test]
    fn wrong_key_cannot_open() {
        let blob = Key32::random().seal(b"secret");
        assert_eq!(Key32::random().open(&blob), Err(CryptoError::Decrypt));
    }

    #[test]
    fn tampered_blob_is_rejected() {
        let k = Key32::random();
        let mut blob = k.seal(b"secret");
        let last = blob.len() - 1;
        blob[last] ^= 0x01;
        assert_eq!(k.open(&blob), Err(CryptoError::Decrypt));
    }

    #[test]
    fn truncated_blob_is_malformed() {
        let k = Key32::random();
        assert_eq!(k.open(&[0u8; 10]), Err(CryptoError::Malformed));
    }

    #[test]
    fn same_plaintext_gives_different_ciphertext() {
        let k = Key32::random();
        assert_ne!(k.seal(b"same"), k.seal(b"same"));
    }

    #[test]
    fn recovery_unwraps_the_same_master_key() {
        let master = Key32::random();
        let wrapped = wrap_master(&master, "recover-me-2026", SALT, "recovery");
        let got = unwrap_master(&wrapped, "recover-me-2026", SALT, "recovery").unwrap();
        assert_eq!(got.as_bytes(), master.as_bytes());
    }

    #[test]
    fn changing_primary_keeps_files_readable() {
        let master = Key32::random();
        let old_wrap = wrap_master(&master, "1234", SALT, "primary");
        let unwrapped = unwrap_master(&old_wrap, "1234", SALT, "primary").unwrap();
        let new_wrap = wrap_master(&unwrapped, "5678", SALT, "primary");
        assert!(unwrap_master(&old_wrap, "5678", SALT, "primary").is_err());
        let again = unwrap_master(&new_wrap, "5678", SALT, "primary").unwrap();
        assert_eq!(again.as_bytes(), master.as_bytes());
    }
}
