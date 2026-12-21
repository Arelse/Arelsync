use crate::vault::{self, Wrapped};
use rand::{rngs::OsRng, RngCore};
use std::{fs, io, path::Path};

fn bad() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "corrupt vault file")
}

fn to_hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn from_hex(s: &str) -> io::Result<Vec<u8>> {
    if s.len() % 2 != 0 {
        return Err(bad());
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|_| bad()))
        .collect()
}

pub fn save(path: &Path, w: &Wrapped) -> io::Result<()> {
    let mut out = format!("salt={}\nprimary={}\n", to_hex(&w.salt), to_hex(&w.primary));
    if let Some(r) = &w.recovery {
        out.push_str(&format!("recovery={}\n", to_hex(r)));
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, out)?;
    fs::rename(tmp, path)
}

pub fn load(path: &Path) -> io::Result<Option<Wrapped>> {
    let text = match fs::read_to_string(path) {
        Ok(t) => t,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let mut salt = None;
    let mut primary = None;
    let mut recovery = None;
    for line in text.lines() {
        let Some((k, v)) = line.split_once('=') else { continue };
        match k {
            "salt" => salt = Some(from_hex(v)?),
            "primary" => primary = Some(from_hex(v)?),
            "recovery" => recovery = Some(from_hex(v)?),
            _ => {}
        }
    }
    let salt: [u8; 16] = salt.ok_or_else(bad)?.try_into().map_err(|_| bad())?;
    Ok(Some(Wrapped {
        salt,
        primary: primary.ok_or_else(bad)?,
        recovery,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_file() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("arelsync_store_{}.txt", OsRng.next_u64()))
    }

    #[test]
    fn save_then_load_still_opens_with_the_same_master_key() {
        let path = tmp_file();
        let (w, master) = vault::create("1234", Some("rec-pass"));
        save(&path, &w).unwrap();
        let loaded = load(&path).unwrap().unwrap();
        assert_eq!(vault::open_primary(&loaded, "1234").unwrap().as_bytes(), master.as_bytes());
        assert_eq!(vault::open_recovery(&loaded, "rec-pass").unwrap().as_bytes(), master.as_bytes());
        let _ = fs::remove_file(path);
    }

    #[test]
    fn missing_file_is_none() {
        assert!(load(&tmp_file()).unwrap().is_none());
    }

    #[test]
    fn corrupt_file_is_an_error() {
        let path = tmp_file();
        fs::write(&path, "salt=zz\n").unwrap();
        assert!(load(&path).is_err());
        let _ = fs::remove_file(path);
    }
}
