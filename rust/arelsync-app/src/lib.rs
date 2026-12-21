slint::include_modules!();

use arelsync_core::{
    crypto::Key32,
    library::{group, Dir, Item, Kind, Library, Scope, SortKey},
    store,
    throttle::Throttle,
    vault::{self, Wrapped},
};
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};
use std::{
    cell::RefCell,
    io,
    path::{Path, PathBuf},
    rc::Rc,
    time::{SystemTime, UNIX_EPOCH},
};

const MIN_PIN: usize = 4;
const MAX_NAME: usize = 60;

#[derive(Clone, Copy, PartialEq)]
enum Step {
    CreateFirst,
    CreateConfirm,
    Unlock,
    Damaged,
}

#[derive(Clone, Copy, PartialEq)]
enum Pick {
    All,
    Album(usize),
    Bin,
}

struct State {
    data_file: PathBuf,
    library_file: PathBuf,
    albums_file: PathBuf,
    wrapped: Option<Wrapped>,
    master: Option<Key32>,
    throttle: Throttle,
    step: Step,
    first: String,
    library: Library,
    albums: Vec<(String, String)>,
    pick: Pick,
    kind: Option<Kind>,
    key: SortKey,
    dir: Dir,
    row_ids: Vec<String>,
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn now_nanos() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)
}

fn sanitize(input: &str, max: usize) -> String {
    input
        .chars()
        .map(|c| if c == '\t' || c == '\n' || c == '\r' { ' ' } else { c })
        .collect::<String>()
        .trim()
        .chars()
        .take(max)
        .collect()
}

fn show(ui: &AppWindow, step: Step) {
    let heading = match step {
        Step::CreateFirst => "Create a PIN",
        Step::CreateConfirm => "Confirm your PIN",
        Step::Unlock => "Enter PIN",
        Step::Damaged => "Safe unavailable",
    };
    ui.set_heading(heading.into());
    ui.set_pin("".into());
}

fn meta(it: &Item) -> String {
    let kind = match it.kind {
        Kind::Image => "Picture",
        Kind::Video => "Video",
        Kind::Text => "Note",
    };
    format!("{kind} · {} KB", (it.size / 1024).max(1))
}

fn build_rows(s: &State) -> (Vec<ItemRow>, Vec<String>) {
    let album_id = match s.pick {
        Pick::Album(i) => s.albums.get(i).map(|a| a.0.as_str()),
        _ => None,
    };
    let scope = match (s.pick, album_id) {
        (Pick::Bin, _) => Scope::Bin,
        (_, Some(id)) => Scope::Album(id),
        _ => Scope::All,
    };
    let view = s.library.view(scope, s.kind, s.key, s.dir);
    let groups = group(&view);
    let multi = groups.len() > 1;

    let mut rows = Vec::new();
    let mut ids = Vec::new();
    for (section, items) in groups {
        if !section.is_empty() || multi {
            let title = if section.is_empty() { "Unsorted".to_string() } else { section.clone() };
            rows.push(ItemRow { id: "".into(), name: "".into(), header: title.into(), meta: "".into() });
            ids.push(String::new());
        }
        for it in items {
            rows.push(ItemRow {
                id: it.id.as_str().into(),
                name: it.name.as_str().into(),
                header: "".into(),
                meta: meta(it).into(),
            });
            ids.push(it.id.clone());
        }
    }
    (rows, ids)
}

fn refresh(ui: &AppWindow, s: &mut State) {
    let (rows, ids) = build_rows(s);
    s.row_ids = ids;
    ui.set_rows(ModelRc::new(VecModel::from(rows)));
    let names: Vec<SharedString> = s.albums.iter().map(|a| SharedString::from(a.1.as_str())).collect();
    ui.set_album_names(ModelRc::new(VecModel::from(names)));
    ui.set_scope_index(match s.pick {
        Pick::All => -1,
        Pick::Bin => -2,
        Pick::Album(i) => i as i32,
    });
    ui.set_scope_mode(match s.pick {
        Pick::All => 0,
        Pick::Album(_) => 1,
        Pick::Bin => 2,
    });
    ui.set_kind_index(match s.kind {
        None | Some(Kind::Text) => 0,
        Some(Kind::Image) => 1,
        Some(Kind::Video) => 2,
    });
    ui.set_sort_index(match s.key {
        SortKey::Taken => 0,
        SortKey::Modified => 1,
        SortKey::Size => 2,
        SortKey::Type => 3,
    });
    ui.set_ascending(s.dir == Dir::Asc);
}

fn persist(s: &State) -> io::Result<()> {
    let master = s
        .master
        .as_ref()
        .ok_or_else(|| io::Error::new(io::ErrorKind::Other, "Safe is locked"))?;
    s.library.save(master, &s.library_file)?;
    let mut text = String::new();
    for (id, name) in &s.albums {
        text.push_str(&format!("{id}\t{name}\n"));
    }
    let tmp = s.albums_file.with_extension("tmp");
    std::fs::write(&tmp, master.seal(text.as_bytes()))?;
    std::fs::rename(tmp, &s.albums_file)
}

fn load_albums(master: &Key32, path: &Path) -> io::Result<Vec<(String, String)>> {
    let blob = match std::fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let plain = master
        .open(&blob)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "cannot decrypt albums"))?;
    let text = String::from_utf8(plain)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "albums file is not text"))?;
    Ok(text
        .lines()
        .filter_map(|l| l.split_once('\t').map(|(a, b)| (a.to_string(), b.to_string())))
        .collect())
}

fn save_and_refresh(ui: &AppWindow, s: &mut State) {
    match persist(s) {
        Ok(()) => ui.set_status("".into()),
        Err(e) => ui.set_status(format!("Could not save: {e}").into()),
    }
    refresh(ui, s);
}

fn open_safe(ui: &AppWindow, s: &mut State, master: Key32) {
    let library = Library::load(&master, &s.library_file);
    let albums = load_albums(&master, &s.albums_file);
    match (library, albums) {
        (Ok(lib), Ok(albs)) => {
            s.library = lib;
            s.albums = albs;
        }
        _ => {
            ui.set_status("Could not open Safe data".into());
            return;
        }
    }
    s.master = Some(master);
    s.throttle.reset();
    s.step = Step::Unlock;
    s.pick = Pick::All;
    s.kind = None;
    s.key = SortKey::Taken;
    s.dir = Dir::Desc;
    ui.set_unlocked(true);
    ui.set_status("".into());
    refresh(ui, s);
}

pub fn run(data_dir: PathBuf) -> Result<(), slint::PlatformError> {
    let _ = std::fs::create_dir_all(&data_dir);
    let data_file = data_dir.join("vault.txt");
    let library_file = data_dir.join("library.bin");
    let albums_file = data_dir.join("albums.bin");

    let (wrapped, step) = match store::load(&data_file) {
        Ok(Some(w)) => (Some(w), Step::Unlock),
        Ok(None) => (None, Step::CreateFirst),
        Err(_) => (None, Step::Damaged),
    };

    let ui = AppWindow::new()?;
    let state = Rc::new(RefCell::new(State {
        data_file,
        library_file,
        albums_file,
        wrapped,
        master: None,
        throttle: Throttle::default(),
        step,
        first: String::new(),
        library: Library::default(),
        albums: Vec::new(),
        pick: Pick::All,
        kind: None,
        key: SortKey::Taken,
        dir: Dir::Desc,
        row_ids: Vec::new(),
    }));
    show(&ui, step);
    if step == Step::Damaged {
        ui.set_status("Vault file is damaged. Nothing was changed.".into());
    }

    let weak = ui.as_weak();
    ui.on_digit(move |d: SharedString| {
        if let Some(ui) = weak.upgrade() {
            let mut pin = ui.get_pin().to_string();
            if pin.len() < 12 {
                pin.push_str(&d);
            }
            ui.set_pin(pin.into());
            ui.set_status("".into());
        }
    });

    let weak = ui.as_weak();
    ui.on_delete_digit(move || {
        if let Some(ui) = weak.upgrade() {
            let mut pin = ui.get_pin().to_string();
            pin.pop();
            ui.set_pin(pin.into());
        }
    });

    let weak = ui.as_weak();
    let st = state.clone();
    ui.on_submit(move || {
        let Some(ui) = weak.upgrade() else { return };
        let pin = ui.get_pin().to_string();
        let mut s = st.borrow_mut();
        if s.master.is_some() {
            return;
        }

        match s.step {
            Step::Damaged => {}
            Step::CreateFirst => {
                if pin.len() < MIN_PIN {
                    ui.set_status(format!("At least {MIN_PIN} digits").into());
                    return;
                }
                s.first = pin;
                s.step = Step::CreateConfirm;
                show(&ui, s.step);
            }
            Step::CreateConfirm => {
                if pin != s.first {
                    ui.set_status("PINs don't match, start again".into());
                    s.first.clear();
                    s.step = Step::CreateFirst;
                    show(&ui, s.step);
                    return;
                }
                let (w, master) = vault::create(&pin, None);
                if let Err(e) = store::save(&s.data_file, &w) {
                    ui.set_status(format!("Could not save: {e}").into());
                    return;
                }
                s.first.clear();
                s.wrapped = Some(w);
                open_safe(&ui, &mut s, master);
            }
            Step::Unlock => {
                ui.set_pin("".into());
                let now = now_secs();
                if let Err(wait) = s.throttle.check(now) {
                    ui.set_status(format!("Too many tries. Wait {wait}s").into());
                    return;
                }
                let result = match s.wrapped.as_ref() {
                    Some(w) => vault::open_primary(w, &pin),
                    None => return,
                };
                match result {
                    Ok(master) => open_safe(&ui, &mut s, master),
                    Err(_) => {
                        s.throttle.record_failure(now);
                        ui.set_status("Wrong PIN".into());
                    }
                }
            }
        }
    });

    let weak = ui.as_weak();
    let st = state.clone();
    ui.on_lock_safe(move || {
        let Some(ui) = weak.upgrade() else { return };
        let mut s = st.borrow_mut();
        s.master = None;
        s.library = Library::default();
        s.albums.clear();
        s.row_ids.clear();
        s.step = Step::Unlock;
        ui.set_rows(ModelRc::new(VecModel::<ItemRow>::default()));
        ui.set_unlocked(false);
        ui.set_status("".into());
        show(&ui, s.step);
    });

    let weak = ui.as_weak();
    let st = state.clone();
    ui.on_select_scope(move |i: i32| {
        let Some(ui) = weak.upgrade() else { return };
        let mut s = st.borrow_mut();
        let album_count = s.albums.len();
        s.pick = match i {
            -1 => Pick::All,
            -2 => Pick::Bin,
            n if n >= 0 && (n as usize) < album_count => Pick::Album(n as usize),
            _ => return,
        };
        refresh(&ui, &mut s);
    });

    let weak = ui.as_weak();
    let st = state.clone();
    ui.on_set_kind(move |i: i32| {
        let Some(ui) = weak.upgrade() else { return };
        let mut s = st.borrow_mut();
        s.kind = match i {
            1 => Some(Kind::Image),
            2 => Some(Kind::Video),
            _ => None,
        };
        refresh(&ui, &mut s);
    });

    let weak = ui.as_weak();
    let st = state.clone();
    ui.on_set_sort(move |i: i32| {
        let Some(ui) = weak.upgrade() else { return };
        let mut s = st.borrow_mut();
        s.key = match i {
            1 => SortKey::Modified,
            2 => SortKey::Size,
            3 => SortKey::Type,
            _ => SortKey::Taken,
        };
        refresh(&ui, &mut s);
    });

    let weak = ui.as_weak();
    let st = state.clone();
    ui.on_toggle_dir(move || {
        let Some(ui) = weak.upgrade() else { return };
        let mut s = st.borrow_mut();
        s.dir = if s.dir == Dir::Asc { Dir::Desc } else { Dir::Asc };
        refresh(&ui, &mut s);
    });

    let weak = ui.as_weak();
    let st = state.clone();
    ui.on_add_item(move |name: SharedString| {
        let Some(ui) = weak.upgrade() else { return };
        let mut s = st.borrow_mut();
        let name = sanitize(&name, MAX_NAME);
        if name.is_empty() {
            ui.set_status("Type a name first".into());
            return;
        }
        let now = now_secs();
        let album_ids = match s.pick {
            Pick::Album(i) => s.albums.get(i).map(|a| vec![a.0.clone()]).unwrap_or_default(),
            _ => Vec::new(),
        };
        let size = name.len() as u64;
        s.library.add(Item {
            id: format!("it{}", now_nanos()),
            kind: Kind::Text,
            name,
            size,
            taken_at: now,
            modified_at: now,
            album_ids,
            section: String::new(),
            deleted: false,
        });
        save_and_refresh(&ui, &mut s);
    });

    let weak = ui.as_weak();
    let st = state.clone();
    ui.on_add_album(move |name: SharedString| {
        let Some(ui) = weak.upgrade() else { return };
        let mut s = st.borrow_mut();
        let name = sanitize(&name, 40);
        if name.is_empty() {
            ui.set_status("Type an album name first".into());
            return;
        }
        s.albums.push((format!("al{}", now_nanos()), name));
        save_and_refresh(&ui, &mut s);
    });

    let weak = ui.as_weak();
    let st = state.clone();
    ui.on_delete_album(move || {
        let Some(ui) = weak.upgrade() else { return };
        let mut s = st.borrow_mut();
        let Pick::Album(n) = s.pick else { return };
        let Some((id, _)) = s.albums.get(n).cloned() else { return };
        s.library.purge_album(&id);
        s.albums.remove(n);
        s.pick = Pick::All;
        save_and_refresh(&ui, &mut s);
    });

    let weak = ui.as_weak();
    let st = state.clone();
    ui.on_row_action(move |i: i32, action: i32, text: SharedString| {
        let Some(ui) = weak.upgrade() else { return };
        let mut s = st.borrow_mut();
        let Some(id) = s.row_ids.get(i as usize).cloned() else { return };
        if id.is_empty() {
            return;
        }
        let in_bin = s.pick == Pick::Bin;
        let album = match s.pick {
            Pick::Album(n) => s.albums.get(n).map(|a| a.0.clone()),
            _ => None,
        };
        match action {
            0 => {
                if in_bin {
                    s.library.restore(&id);
                } else {
                    s.library.trash(&id);
                }
            }
            1 if in_bin => {
                s.library.delete_forever(&id);
            }
            2 => {
                if let Some(a) = album {
                    let has = s
                        .library
                        .view(Scope::Album(&a), None, SortKey::Taken, Dir::Asc)
                        .iter()
                        .any(|x| x.id == id);
                    if has {
                        s.library.remove_from_album(&id, &a);
                    } else {
                        s.library.add_to_album(&id, &a);
                    }
                }
            }
            3 => {
                s.library.set_section(&id, &sanitize(&text, 40));
            }
            _ => {}
        }
        save_and_refresh(&ui, &mut s);
    });

    ui.run()
}

#[cfg(target_os = "android")]
#[no_mangle]
fn android_main(app: slint::android::AndroidApp) {
    slint::android::init(app).unwrap();
    run(PathBuf::from("arelsync-data")).unwrap();
}
