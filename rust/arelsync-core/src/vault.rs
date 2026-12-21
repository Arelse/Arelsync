use crate::crypto::{unwrap_master, wrap_master, CryptoError, Key32};
use rand::{rngs::OsRng, RngCore};
use std::{fs, io, path::PathBuf};

pub struct Wrapped {
    pub salt: [u8; 16],
    pub primary: Vec<u8>,
    pub recovery: Option<Vec<u8>>,
}

fn new_salt() -> [u8; 16] {
    let mut s = [0u8; 16];
    OsRng.fill_bytes(&mut s);
    s
}

pub fn create(primary: &str, recovery: Option<&str>) -> (Wrapped, Key32) {
    let master = Key32::random();
    let salt = new_salt();
    let w = Wrapped {
        salt,
        primary: wrap_master(&master, primary, &salt, "primary"),
        recovery: recovery.map(|r| wrap_master(&master, r, &salt, "recovery")),
    };
    (w, master)
}

pub fn open_primary(w: &Wrapped, secret: &str) -> Result<Key32, CryptoError> {
    unwrap_master(&w.primary, secret, &w.salt, "primary")
}

pub fn open_recovery(w: &Wrapped, secret: &str) -> Result<Key32, CryptoError> {
    let r = w.recovery.as_ref().ok_or(CryptoError::Malformed)?;
    unwrap_master(r, secret, &w.salt, "recovery")
}

pub fn change_primary(w: &mut Wrapped, master: &Key32, new_primary: &str) {
    w.primary = wrap_master(master, new_primary, &w.salt, "primary");
}

pub fn set_recovery(w: &mut Wrapped, master: &Key32, recovery: &str) {
    w.recovery = Some(wrap_master(master, recovery, &w.salt, "recovery"));
}

pub struct ItemStore {
    dir: PathBuf,
}

impl ItemStore {
    pub fn open(dir: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(&dir)?;
        Ok(ItemStore { dir })
    }

    fn path(&self, id: &str) -> io::Result<PathBuf> {
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "bad item id"));
        }
        Ok(self.dir.join(format!("{id}.bin")))
    }

    pub fn put(&self, master: &Key32, id: &str, plaintext: &[u8]) -> io::Result<()> {
        let p = self.path(id)?;
        let tmp = p.with_extension("tmp");
        fs::write(&tmp, master.seal(plaintext))?;
        fs::rename(tmp, p)
    }

    pub fn get(&self, master: &Key32, id: &str) -> io::Result<Vec<u8>> {
        let blob = fs::read(self.path(id)?)?;
        master
            .open(&blob)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "cannot decrypt item"))
    }

    pub fn delete(&self, id: &str) -> io::Result<()> {
        fs::remove_file(self.path(id)?)
    }

    pub fn list(&self) -> io::Result<Vec<String>> {
        let mut ids: Vec<String> = fs::read_dir(&self.dir)?
            .filter_map(|e| e.ok())
            .filter_map(|e| {
                let name = e.file_name().into_string().ok()?;
                name.strip_suffix(".bin").map(|s| s.to_string())
            })
            .collect();
        ids.sort();
        Ok(ids)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_dir(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("arelsync_{name}_{}", OsRng.next_u64()))
    }

    #[test]
    fn primary_and_recovery_open_the_same_master_key() {
        let (w, master) = create("1234", Some("rec-pass"));
        assert_eq!(open_primary(&w, "1234").unwrap().as_bytes(), master.as_bytes());
        assert_eq!(open_recovery(&w, "rec-pass").unwrap().as_bytes(), master.as_bytes());
    }

    #[test]
    fn wrong_primary_fails() {
        let (w, _) = create("1234", None);
        assert!(open_primary(&w, "9999").is_err());
    }

    #[test]
    fn no_recovery_is_an_error() {
        let (w, _) = create("1234", None);
        assert!(open_recovery(&w, "anything").is_err());
    }

    #[test]
    fn change_primary_keeps_master_key() {
        let (mut w, master) = create("1234", None);
        change_primary(&mut w, &master, "5678");
        assert!(open_primary(&w, "1234").is_err());
        assert_eq!(open_primary(&w, "5678").unwrap().as_bytes(), master.as_bytes());
    }

    #[test]
    fn item_round_trip_and_delete() {
        let (_, master) = create("1234", None);
        let dir = tmp_dir("items");
        let store = ItemStore::open(dir.clone()).unwrap();
        store.put(&master, "img_1", b"pixels").unwrap();
        assert_eq!(store.get(&master, "img_1").unwrap(), b"pixels");
        store.delete("img_1").unwrap();
        assert!(store.get(&master, "img_1").is_err());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn item_on_disk_is_not_plaintext() {
        let (_, master) = create("1234", None);
        let dir = tmp_dir("plain");
        let store = ItemStore::open(dir.clone()).unwrap();
        store.put(&master, "img_2", b"pixels").unwrap();
        let raw = fs::read(dir.join("img_2.bin")).unwrap();
        assert!(!raw.windows(6).any(|w| w == b"pixels"));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn rejects_path_traversal_ids() {
        let (_, master) = create("1234", None);
        let dir = tmp_dir("ids");
        let store = ItemStore::open(dir.clone()).unwrap();
        assert!(store.put(&master, "../evil", b"x").is_err());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn list_returns_sorted_ids() {
        let (_, master) = create("1234", None);
        let dir = tmp_dir("list");
        let store = ItemStore::open(dir.clone()).unwrap();
        store.put(&master, "b_two", b"x").unwrap();
        store.put(&master, "a_one", b"y").unwrap();
        assert_eq!(store.list().unwrap(), vec!["a_one".to_string(), "b_two".to_string()]);
        let _ = fs::remove_dir_all(dir);
    }
}
