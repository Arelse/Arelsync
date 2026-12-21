slint::include_modules!();

use arelsync_core::lock::{LockError, Vault};
use slint::{ComponentHandle, SharedString};
use std::{
    cell::RefCell,
    rc::Rc,
    time::{SystemTime, UNIX_EPOCH},
};

const MIN_PIN: usize = 4;

#[derive(PartialEq)]
enum Step {
    CreateFirst,
    CreateConfirm,
    Unlock,
}

struct State {
    vault: Vault,
    step: Step,
    first: String,
}

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn show(ui: &LockScreen, step: &Step) {
    let heading = match step {
        Step::CreateFirst => "Create a PIN",
        Step::CreateConfirm => "Confirm your PIN",
        Step::Unlock => "Enter PIN",
    };
    ui.set_heading(heading.into());
    ui.set_pin("".into());
}

pub fn run() -> Result<(), slint::PlatformError> {
    let ui = LockScreen::new()?;
    let state = Rc::new(RefCell::new(State {
        vault: Vault::new(),
        step: Step::CreateFirst,
        first: String::new(),
    }));
    show(&ui, &Step::CreateFirst);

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
            Step::CreateFirst => {
                if pin.len() < MIN_PIN {
                    ui.set_status(format!("At least {MIN_PIN} digits").into());
                    return;
                }
                s.first = pin;
                s.step = Step::CreateConfirm;
                show(&ui, &s.step);
            }
            Step::CreateConfirm => {
                if pin != s.first {
                    ui.set_status("PINs don't match, start again".into());
                    s.step = Step::CreateFirst;
                    s.first.clear();
                    show(&ui, &s.step);
                    return;
                }
                s.vault.set_primary(&pin);
                s.first.clear();
                s.step = Step::Unlock;
                show(&ui, &s.step);
                ui.set_status("Safe created".into());
            }
            Step::Unlock => {
                ui.set_pin("".into());
                match s.vault.unlock(&pin, now_secs()) {
                    Ok(()) => ui.set_status("Unlocked".into()),
                    Err(LockError::WrongSecret) => ui.set_status("Wrong PIN".into()),
                    Err(e) => ui.set_status(format!("{e:?}").into()),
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
    run().unwrap();
}
