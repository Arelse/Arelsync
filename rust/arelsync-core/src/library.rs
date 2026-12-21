use crate::crypto::Key32;
use serde::{Deserialize, Serialize};
use std::{fs, io, path::Path};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Kind {
    Image,
    Video,
    Text,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SortKey {
    Taken,
    Modified,
    Size,
    Type,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dir {
    Asc,
    Desc,
}

#[derive(Clone, Copy, Debug)]
pub enum Scope<'a> {
    All,
    Album(&'a str),
    Bin,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Item {
    pub id: String,
    pub kind: Kind,
    pub name: String,
    pub size: u64,
    pub taken_at: u64,
    pub modified_at: u64,
    pub album_ids: Vec<String>,
    pub section: String,
    pub deleted: bool,
}

#[derive(Default, Debug, Serialize, Deserialize)]
pub struct Library {
    items: Vec<Item>,
}

pub fn sort_items(items: &mut [&Item], key: SortKey, dir: Dir) {
    items.sort_by(|a, b| {
        let ord = match key {
            SortKey::Taken => a.taken_at.cmp(&b.taken_at),
            SortKey::Modified => a.modified_at.cmp(&b.modified_at),
            SortKey::Size => a.size.cmp(&b.size),
            SortKey::Type => (a.kind as u8)
                .cmp(&(b.kind as u8))
                .then(a.taken_at.cmp(&b.taken_at)),
        };
        match dir {
            Dir::Asc => ord,
            Dir::Desc => ord.reverse(),
        }
    });
}

// Groups items by section, keeping the order in which sections first appear.
pub fn group<'a>(items: &[&'a Item]) -> Vec<(String, Vec<&'a Item>)> {
    let mut out: Vec<(String, Vec<&'a Item>)> = Vec::new();
    for &it in items {
        if let Some(pos) = out.iter().position(|(name, _)| *name == it.section) {
            out[pos].1.push(it);
        } else {
            out.push((it.section.clone(), vec![it]));
        }
    }
    out
}

impl Library {
    pub fn add(&mut self, item: Item) {
        self.items.push(item);
    }

    pub fn view(&self, scope: Scope<'_>, kind: Option<Kind>, key: SortKey, dir: Dir) -> Vec<&Item> {
        let mut v: Vec<&Item> = self
            .items
            .iter()
            .filter(|it| match scope {
                Scope::Bin => it.deleted,
                Scope::All => !it.deleted,
                Scope::Album(id) => !it.deleted && it.album_ids.iter().any(|a| a.as_str() == id),
            })
            .filter(|it| kind.map_or(true, |k| it.kind == k))
            .collect();
        sort_items(&mut v, key, dir);
        v
    }

    fn get_mut(&mut self, id: &str) -> Option<&mut Item> {
        self.items.iter_mut().find(|i| i.id == id)
    }

    pub fn trash(&mut self, id: &str) -> bool {
        self.set_deleted(id, true)
    }

    pub fn restore(&mut self, id: &str) -> bool {
        self.set_deleted(id, false)
    }

    fn set_deleted(&mut self, id: &str, deleted: bool) -> bool {
        match self.get_mut(id) {
            Some(i) => {
                i.deleted = deleted;
                true
            }
            None => false,
        }
    }

    pub fn delete_forever(&mut self, id: &str) -> bool {
        let before = self.items.len();
        self.items.retain(|i| i.id != id);
        self.items.len() != before
    }

    pub fn add_to_album(&mut self, id: &str, album: &str) -> bool {
        match self.get_mut(id) {
            Some(i) => {
                if !i.album_ids.iter().any(|a| a.as_str() == album) {
                    i.album_ids.push(album.to_string());
                }
                true
            }
            None => false,
        }
    }

    pub fn remove_from_album(&mut self, id: &str, album: &str) -> bool {
        match self.get_mut(id) {
            Some(i) => {
                i.album_ids.retain(|a| a.as_str() != album);
                true
            }
            None => false,
        }
    }

    pub fn set_section(&mut self, id: &str, section: &str) -> bool {
        match self.get_mut(id) {
            Some(i) => {
                i.section = section.to_string();
                true
            }
            None => false,
        }
    }

        pub fn purge_album(&mut self, album: &str) {
        for it in self.items.iter_mut() {
            it.album_ids.retain(|a| a.as_str() != album);
        }
    }

    pub fn save(&self, master: &Key32, path: &Path) -> io::Result<()> {
        let json = serde_json::to_vec(self).map_err(|e| io::Error::new(io::ErrorKind::Other, e))?;
        let tmp = path.with_extension("tmp");
        fs::write(&tmp, master.seal(&json))?;
        fs::rename(tmp, path)
    }

    pub fn load(master: &Key32, path: &Path) -> io::Result<Self> {
        let blob = match fs::read(path) {
            Ok(b) => b,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(e) => return Err(e),
        };
        let plain = master
            .open(&blob)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "cannot decrypt library"))?;
        serde_json::from_slice(&plain).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::{rngs::OsRng, RngCore};

    fn item(id: &str, kind: Kind, size: u64, taken: u64, section: &str, albums: &[&str]) -> Item {
        Item {
            id: id.into(),
            kind,
            name: id.into(),
            size,
            taken_at: taken,
            modified_at: taken,
            album_ids: albums.iter().map(|s| s.to_string()).collect(),
            section: section.into(),
            deleted: false,
        }
    }

    fn ids(v: &[&Item]) -> Vec<String> {
        v.iter().map(|i| i.id.clone()).collect()
    }

    #[test]
    fn all_scope_hides_bin_items() {
        let mut lib = Library::default();
        lib.add(item("a", Kind::Image, 1, 1, "", &[]));
        lib.add(item("b", Kind::Image, 1, 2, "", &[]));
        lib.trash("a");
        assert_eq!(ids(&lib.view(Scope::All, None, SortKey::Taken, Dir::Asc)), vec!["b"]);
        assert_eq!(ids(&lib.view(Scope::Bin, None, SortKey::Taken, Dir::Asc)), vec!["a"]);
    }

    #[test]
    fn album_scope_only_shows_members() {
        let mut lib = Library::default();
        lib.add(item("a", Kind::Image, 1, 1, "", &["x"]));
        lib.add(item("b", Kind::Image, 1, 2, "", &[]));
        assert_eq!(ids(&lib.view(Scope::Album("x"), None, SortKey::Taken, Dir::Asc)), vec!["a"]);
    }

    #[test]
    fn kind_filter_selects_videos() {
        let mut lib = Library::default();
        lib.add(item("p", Kind::Image, 1, 1, "", &[]));
        lib.add(item("v", Kind::Video, 1, 2, "", &[]));
        assert_eq!(ids(&lib.view(Scope::All, Some(Kind::Video), SortKey::Taken, Dir::Asc)), vec!["v"]);
    }

    #[test]
    fn taken_desc_is_newest_first() {
        let mut lib = Library::default();
        lib.add(item("a", Kind::Image, 1, 10, "", &[]));
        lib.add(item("b", Kind::Image, 1, 30, "", &[]));
        lib.add(item("c", Kind::Image, 1, 20, "", &[]));
        assert_eq!(ids(&lib.view(Scope::All, None, SortKey::Taken, Dir::Desc)), vec!["b", "c", "a"]);
    }

    #[test]
    fn size_asc_is_smallest_first() {
        let mut lib = Library::default();
        lib.add(item("a", Kind::Image, 300, 1, "", &[]));
        lib.add(item("b", Kind::Image, 900, 2, "", &[]));
        lib.add(item("c", Kind::Image, 100, 3, "", &[]));
        assert_eq!(ids(&lib.view(Scope::All, None, SortKey::Size, Dir::Asc)), vec!["c", "a", "b"]);
    }

    #[test]
    fn type_asc_puts_images_before_videos() {
        let mut lib = Library::default();
        lib.add(item("v", Kind::Video, 1, 1, "", &[]));
        lib.add(item("p", Kind::Image, 1, 2, "", &[]));
        assert_eq!(ids(&lib.view(Scope::All, None, SortKey::Type, Dir::Asc)), vec!["p", "v"]);
    }

    #[test]
    fn sections_keep_first_seen_order() {
        let mut lib = Library::default();
        lib.add(item("a", Kind::Image, 1, 1, "B", &[]));
        lib.add(item("b", Kind::Image, 1, 2, "A", &[]));
        lib.add(item("c", Kind::Image, 1, 3, "B", &[]));
        let view = lib.view(Scope::All, None, SortKey::Taken, Dir::Asc);
        let groups = group(&view);
        assert_eq!(groups[0].0, "B");
        assert_eq!(groups[0].1.len(), 2);
        assert_eq!(groups[1].0, "A");
    }

    #[test]
    fn trash_restore_and_delete_forever() {
        let mut lib = Library::default();
        lib.add(item("a", Kind::Image, 1, 1, "", &[]));
        assert!(lib.trash("a"));
        assert!(lib.restore("a"));
        assert_eq!(ids(&lib.view(Scope::All, None, SortKey::Taken, Dir::Asc)), vec!["a"]);
        assert!(lib.trash("a"));
        assert!(lib.delete_forever("a"));
        assert!(lib.view(Scope::Bin, None, SortKey::Taken, Dir::Asc).is_empty());
    }

    #[test]
    fn album_membership_add_and_remove() {
        let mut lib = Library::default();
        lib.add(item("a", Kind::Image, 1, 1, "", &[]));
        assert!(lib.add_to_album("a", "x"));
        assert!(lib.add_to_album("a", "x"));
        assert_eq!(ids(&lib.view(Scope::Album("x"), None, SortKey::Taken, Dir::Asc)), vec!["a"]);
        assert!(lib.remove_from_album("a", "x"));
        assert!(lib.view(Scope::Album("x"), None, SortKey::Taken, Dir::Asc).is_empty());
    }

    #[test]
    fn save_then_load_round_trips_and_is_encrypted() {
        let master = Key32::random();
        let path = std::env::temp_dir().join(format!("arelsync_lib_{}.bin", OsRng.next_u64()));
        let mut lib = Library::default();
        lib.add(item("secret-name-id", Kind::Image, 1, 1, "", &[]));
        lib.save(&master, &path).unwrap();

        let raw = fs::read(&path).unwrap();
        assert!(!raw.windows(11).any(|w| w == b"secret-name"));

        let loaded = Library::load(&master, &path).unwrap();
        assert_eq!(loaded.items, lib.items);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn missing_file_loads_empty_library() {
        let master = Key32::random();
        let path = std::env::temp_dir().join(format!("arelsync_none_{}.bin", OsRng.next_u64()));
        assert!(Library::load(&master, &path).unwrap().items.is_empty());
   }
    
    #[test]
    fn purge_album_removes_membership_but_keeps_items() {
        let mut lib = Library::default();
        lib.add(item("a", Kind::Image, 1, 1, "", &["x"]));
        lib.purge_album("x");
        assert!(lib.view(Scope::Album("x"), None, SortKey::Taken, Dir::Asc).is_empty());
        assert_eq!(ids(&lib.view(Scope::All, None, SortKey::Taken, Dir::Asc)), vec!["a"]);
    }
