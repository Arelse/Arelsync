slint::include_modules!();

use arelsync_core::{
    crypto::Key32,
    store,
    throttle::Throttle,
    vault::{self, Wrapped},
};
use slint::{ComponentHandle, SharedString};
use std::{
    cell::RefCell,
    path::PathBuf,
    rc::Rc,
    time::{SystemTime, UNIX_EPOCH},
};

const MIN_PIN: usize = 4;

#[derive(Clone, Copy, PartialEq)]
enum Step {
    CreateFirst,
    CreateConfirm,
    Unlock,
    Unlocked,
    Damaged,
}

struct State {
    data_file: PathBuf,
    wrapped: Option<Wrapped>,
    master: Option<Key32>,
    throttle: Throttle,
    step: Step,
    first: String,
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn show(ui: &LockScreen, step: Step) {
    let heading = match step {
        Step::CreateFirst => "Create a PIN",
        Step::CreateConfirm => "Confirm your PIN",
        Step::Unlock => "Enter PIN",
        Step::Unlocked => "Safe is open",
        Step::Damaged => "Safe unavailable",
    };
    ui.set_heading(heading.into());
    ui.set_pin("".into());
}

pub fn run(data_dir: PathBuf) -> Result<(), slint::PlatformError> {
    let _ = std::fs::create_dir_all(&data_dir);
    let data_file = data_dir.join("vault.txt");

    let (wrapped, step) = match store::load(&data_file) {
        Ok(Some(w)) => (Some(w), Step::Unlock),
        Ok(None) => (None, Step::CreateFirst),
        Err(_) => (None, Step::Damaged),
    };

    let ui = LockScreen::new()?;
    let state = Rc::new(RefCell::new(State {
        data_file,
        wrapped,
        master: None,
        throttle: Throttle::default(),
        step,
        first: String::new(),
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

        match s.step {
            Step::Damaged | Step::Unlocked => {}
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
                s.master = Some(master);
                s.throttle.reset();
                s.step = Step::Unlocked;
                show(&ui, s.step);
                ui.set_status("Safe created".into());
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
                    Ok(master) => {
                        s.throttle.reset();
                        s.master = Some(master);
                        s.step = Step::Unlocked;
                        show(&ui, s.step);
                        ui.set_status("Unlocked".into());
                    }
                    Err(_) => {
                        s.throttle.record_failure(now);
                        ui.set_status("Wrong PIN".into());
                    }
                }
            }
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
