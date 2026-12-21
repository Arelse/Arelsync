const MAX_FAILS: u32 = 5;

#[derive(Default)]
pub struct Throttle {
    fails: u32,
    locked_until: u64,
}

impl Throttle {
    pub fn check(&self, now: u64) -> Result<(), u64> {
        if self.locked_until > now {
            Err(self.locked_until - now)
        } else {
            Ok(())
        }
    }

    pub fn record_failure(&mut self, now: u64) {
        self.fails += 1;
        if self.fails >= MAX_FAILS {
            let penalty = (30 * (self.fails - (MAX_FAILS - 1))).min(300) as u64;
            self.locked_until = now + penalty;
        }
    }

    pub fn reset(&mut self) {
        *self = Throttle::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locks_after_five_failures_then_recovers() {
        let mut t = Throttle::default();
        for _ in 0..5 {
            t.record_failure(100);
        }
        assert_eq!(t.check(100), Err(30));
        assert!(t.check(131).is_ok());
    }

    #[test]
    fn reset_clears_failures() {
        let mut t = Throttle::default();
        for _ in 0..5 {
            t.record_failure(100);
        }
        t.reset();
        assert!(t.check(100).is_ok());
    }
}
