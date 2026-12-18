fn main() {
    #[cfg(target_os = "windows")]
    {
        println!("cargo:rerun-if-changed=assets/hearth-vault.ico");
        let mut res = winresource::WindowsResource::new();
        res.set_icon("assets/hearth-vault.ico");
        res.set("ProductName", "Hearth Vault");
        res.set("FileDescription", "Hearth Money Privacy Vault");
        res.set("CompanyName", "Hearth Money");
        if let Err(err) = res.compile() {
            panic!("failed to compile Windows icon/version resource: {err}");
        }
    }
}
