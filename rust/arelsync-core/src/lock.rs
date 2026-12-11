use pbkdf2::pbkdf2_hmac;
use rand::{rngs::OsRng, RngCore};
use sha2::Sha256;
use subtle::ConstantTimeEq;

const ITERATIONS: u32 = 120_000;
const KEY_LEN: usize = 32;
const SALT_LEN: usize = 16;
const MAX_FAILS: u32 = 5;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LockError {
    NotSet,
    WrongSecret,
    TooManyAttempts { wait_secs: u64 },
}

#[derive(Clone)]
struct Secret {
    salt: [u8; SALT_LEN],
    hash: [u8; KEY_LEN],
}

fn derive(secret: &[u8], salt: &[u8]) -> [u8; KEY_LEN] {
    let mut out = [0u8; KEY_LEN];
    pbkdf2_hmac::<Sha256>(secret, salt, ITERATIONS, &mut out);
    out
}

impl Secret {
    fn new(secret: &str) -> Self {
        let mut salt = [0u8; SALT_LEN];
        OsRng.fill_bytes(&mut salt);
        Secret { salt, hash: derive(secret.as_bytes(), &salt) }
    }

    fn matches(&self, secret: &str) -> bool {
        derive(secret.as_bytes(), &self.salt)
            .as_slice()
            .ct_eq(self.hash.as_slice())
            .into()
    }
}

#[derive(Default)]
struct Throttle {
    fails: u32,
    locked_until: u64,
}

impl Throttle {
    fn check(&self, now: u64) -> Result<(), LockError> {
        if self.locked_until > now {
            Err(LockError::TooManyAttempts { wait_secs: self.locked_until - now })
        } else {
            Ok(())
        }
    }

    fn record_failure(&mut self, now: u64) {
        self.fails += 1;
        if self.fails >= MAX_FAILS {
            let penalty = (30 * (self.fails - (MAX_FAILS - 1))).min(300) as u64;
            self.locked_until = now + penalty;
        }
    }

    fn reset(&mut self) {
        *self = Throttle::default();
    }
}

#[derive(Default)]
pub struct Vault {
    primary: Option<Secret>,
    recovery: Option<Secret>,
    throttle: Throttle,
}

impl Vault {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_set(&self) -> bool {
        self.primary.is_some()
    }

    pub fn set_primary(&mut self, secret: &str) {
        self.primary = Some(Secret::new(secret));
        self.throttle.reset();
    }

    pub fn set_recovery(&mut self, secret: &str) {
        self.recovery = Some(Secret::new(secret));
    }

    pub fn clear_recovery(&mut self) {
        self.recovery = None;
    }

    pub fn has_recovery(&self) -> bool {
        self.recovery.is_some()
    }

    pub fn unlock(&mut self, secret: &str, now: u64) -> Result<(), LockError> {
        let s = self.primary.as_ref().ok_or(LockError::NotSet)?;
        self.throttle.check(now)?;
        if s.matches(secret) {
            self.throttle.reset();
            Ok(())
        } else {
            self.throttle.record_failure(now);
            Err(LockError::WrongSecret)
        }
    }

    pub fn recover(&mut self, secret: &str, now: u64) -> Result<(), LockError> {
        let s = self.recovery.as_ref().ok_or(LockError::NotSet)?;
        self.throttle.check(now)?;
        if s.matches(secret) {
            self.throttle.reset();
            Ok(())
        } else {
            self.throttle.record_failure(now);
            Err(LockError::WrongSecret)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unlocks_with_correct_secret() {
        let mut v = Vault::new();
        v.set_primary("1234");
        assert!(v.unlock("1234", 0).is_ok());
    }

    #[test]
    fn rejects_wrong_secret() {
        let mut v = Vault::new();
        v.set_primary("1234");
        assert_eq!(v.unlock("9999", 0), Err(LockError::WrongSecret));
    }

    #[test]
    fn secret_is_case_sensitive() {
        let mut v = Vault::new();
        v.set_primary("Blue$ky42");
        assert!(v.unlock("blue$ky42", 0).is_err());
    }

    #[test]
    fn unset_vault_reports_not_set() {
        let mut v = Vault::new();
        assert_eq!(v.unlock("x", 0), Err(LockError::NotSet));
    }

    #[test]
    fn recovery_is_separate_from_primary() {
        let mut v = Vault::new();
        v.set_primary("1234");
        v.set_recovery("recover-me-2026");
        assert!(v.recover("recover-me-2026", 0).is_ok());
        assert!(v.unlock("recover-me-2026", 0).is_err());
    }

    #[test]
    fn cleared_recovery_no_longer_works() {
        let mut v = Vault::new();
        v.set_primary("1234");
        v.set_recovery("recover-me-2026");
        v.clear_recovery();
        assert_eq!(v.recover("recover-me-2026", 0), Err(LockError::NotSet));
    }

    #[test]
    fn throttles_after_five_failures_then_recovers() {
        let mut v = Vault::new();
        v.set_primary("1234");
        for _ in 0..5 {
            let _ = v.unlock("x", 100);
        }
        assert!(matches!(v.unlock("1234", 100), Err(LockError::TooManyAttempts { .. })));
        assert!(v.unlock("1234", 131).is_ok());
    }
      }
