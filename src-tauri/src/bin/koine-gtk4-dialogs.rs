//! Platform selector for the GTK4 dialog helper.

#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

#[cfg(target_os = "linux")]
#[path = "../gtk4_dialogs_helper.rs"]
mod linux;

#[cfg(target_os = "linux")]
fn main() {
    linux::main();
}

#[cfg(not(target_os = "linux"))]
fn main() {
    eprintln!("koine-gtk4-dialogs is only available on Linux");
    std::process::exit(1);
}
