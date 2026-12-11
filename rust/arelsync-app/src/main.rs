slint::include_modules!();

use arelsync_core::lock::{LockError, Vault};
use slint::{ComponentHandle, SharedString};
use std::{
    cell::RefCell,
    rc::Rc,
    time::{SystemTime, UNIX_EPOCH},
};

fn now_secs() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn main() -> Result<(), slint::PlatformError> {
    let ui = LockScreen::new()?;
    let vault = Rc::new(RefCell::new(Vault::new()));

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
    let v = vault.clone();
    ui.on_submit(move || {
        let Some(ui) = weak.upgrade() else { return };
        let pin = ui.get_pin().to_string();
        if !v.borrow().is_set() {
            ui.set_status("No Safe set up yet".into());
            return;
        }
        let result = v.borrow_mut().unlock(&pin, now_secs());
        match result {
            Ok(()) => {
                ui.set_pin("".into());
                ui.set_status("Unlocked".into());
            }
            Err(LockError::WrongSecret) => {
                ui.set_pin("".into());
                ui.set_status("Wrong PIN".into());
            }
            Err(e) => ui.set_status(format!("{e:?}").into()),
        }
    });

    ui.run()
}
