//! Gives the Windows executable its icon (which the window uses too) and its name.

fn main() {
    println!("cargo::rerun-if-changed=assets/icon.ico");
    #[cfg(windows)]
    winresource::WindowsResource::new()
        .set_icon("assets/icon.ico")
        .set("ProductName", "Soundbound")
        .set("FileDescription", "Soundbound")
        .compile()
        .expect("could not add the icon to the executable");
}
