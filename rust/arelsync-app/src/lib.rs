slint::include_modules!();

use arelsync_core::{
    crypto::Key32,
    store,
    throttle::Throttle,
    vault::{self, ItemStore, Wrapped},
};
use slint::{ComponentHandle, ModelRc, SharedString, VecModel};
use std::{
    cell::RefCell,
    path::PathBuf,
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

struct State {
    data_file: PathBuf,
    items_dir: PathBuf,
    wrapped: Option<Wrapped>,
    master: Option<Key32>,
    throttle: Throttle,
    step: Step,
    first: String,
    ids: Vec<String>,
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn now_nanos() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)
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

fn reload(ui: &AppWindow, s: &mut State) {
    let Some(master) = s.master.as_ref() else { return };
    let store = match ItemStore::open(s.items_dir.clone()) {
        Ok(st) => st,
        Err(e) => {
            ui.set_status(format!("Could not open items: {e}").into());
            return;
        }
    };
    let ids = store.list().unwrap_or_default();
    let names: Vec<SharedString> = ids
        .iter()
        .map(|id| {
            let bytes = store.get(master, id).unwrap_or_default();
            SharedString::from(String::from_utf8_lossy(&bytes).to_string())
        })
        .collect();
    ui.set_items(ModelRc::new(VecModel::from(names)));
    s.ids = ids;
}

fn open_safe(ui: &AppWindow, s: &mut State, master: Key32) {
    s.master = Some(master);
    s.throttle.reset();
    s.step = Step::Unlock;
    ui.set_unlocked(true);
    ui.set_status("".into());
    reload(ui, s);
}

pub fn run(data_dir: PathBuf) -> Result<(), slint::PlatformError> {
    let _ = std::fs::create_dir_all(&data_dir);
    let data_file = data_dir.join("vault.txt");
    let items_dir = data_dir.join("items");

    let (wrapped, step) = match store::load(&data_file) {
        Ok(Some(w)) => (Some(w), Step::Unlock),
        Ok(None) => (None, Step::CreateFirst),
        Err(_) => (None, Step::Damaged),
    };

    let ui = AppWindow::new()?;
    let state = Rc::new(RefCell::new(State {
        data_file,
        items_dir,
        wrapped,
        master: None,
        throttle: Throttle::default(),
        step,
        first: String::new(),
        ids: Vec::new(),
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
        s.ids.clear();
        s.step = Step::Unlock;
        ui.set_items(ModelRc::new(VecModel::<SharedString>::default()));
        ui.set_unlocked(false);
        ui.set_status("".into());
        show(&ui, s.step);
    });

    let weak = ui.as_weak();
    let st = state.clone();
    ui.on_add_item(move |name: SharedString| {
        let Some(ui) = weak.upgrade() else { return };
        let mut s = st.borrow_mut();
        let name = name.trim().chars().take(MAX_NAME).collect::<String>();
        if name.is_empty() {
            ui.set_status("Type a name first".into());
            return;
        }
        let Some(master) = s.master.as_ref() else { return };
        let store = match ItemStore::open(s.items_dir.clone()) {
            Ok(st) => st,
            Err(e) => {
                ui.set_status(format!("Could not open items: {e}").into());
                return;
            }
        };
        let id = format!("it{}", now_nanos());
        match store.put(master, &id, name.as_bytes()) {
            Ok(()) => {
                ui.set_status("".into());
                reload(&ui, &mut s);
            }
            Err(e) => ui.set_status(format!("Could not save item: {e}").into()),
        }
    });

    let weak = ui.as_weak();
    let st = state.clone();
    ui.on_remove_item(move |index: i32| {
        let Some(ui) = weak.upgrade() else { return };
        let mut s = st.borrow_mut();
        let Some(id) = s.ids.get(index as usize).cloned() else { return };
        let store = match ItemStore::open(s.items_dir.clone()) {
            Ok(st) => st,
            Err(e) => {
                ui.set_status(format!("Could not open items: {e}").into());
                return;
            }
        };
        match store.delete(&id) {
            Ok(()) => reload(&ui, &mut s),
            Err(e) => ui.set_status(format!("Could not delete: {e}").into()),
        }
    });

    ui.run()
}

#[cfg(target_os = "android")]
#[no_mangle]
fn android_main(app: slint::android::AndroidApp) {
    slint::android::init(app).unwrap();
    run(PathBuf::from("arelsync-data")).unwrap();
}
