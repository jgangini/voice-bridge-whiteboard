use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};

const FILE_NAME: &str = "CodexVoiceBridge/soniox-balance.key";

fn location() -> Result<PathBuf, String> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(FILE_NAME))
        .ok_or_else(|| "Could not find the Windows local app data folder.".into())
}

pub fn present() -> bool {
    location().is_ok_and(|path| path.is_file())
}

pub fn read() -> Result<String, String> {
    read_from(&location()?)
}

fn read_from(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => "Save your organization Balance API key in Settings.",
        _ => "Could not read the Balance API key. Check the file permissions.",
    })?;
    let mut value = String::new();
    file.take(4097)
        .read_to_string(&mut value)
        .map_err(|_| "Could not read the Balance API key. Save it again in Settings.")?;
    if value.is_empty() || value.len() > 4096 || !value.bytes().all(|byte| byte.is_ascii_graphic())
    {
        return Err("Invalid Balance API key. Save it again in Settings.".into());
    }
    Ok(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;
    use std::process::{Command, Stdio};

    #[test]
    fn balance_writer_uses_only_the_host_folder_and_preserves_valid_keys() {
        let fixture = tempfile::tempdir().unwrap();
        let scripts = fixture.path().join("project/scripts");
        fs::create_dir_all(&scripts).unwrap();
        let script = scripts.join("set-key.ps1");
        fs::write(&script, include_bytes!("../../scripts/set-key.ps1")).unwrap();
        let local = fixture.path().join("appdata");
        let key_path = local.join(FILE_NAME);
        let save = |test_value: &str| {
            let mut child = Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                ])
                .arg(&script)
                .args(["-FromStdin", "-BalanceKey"])
                .env("LOCALAPPDATA", &local)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            child
                .stdin
                .take()
                .unwrap()
                .write_all(test_value.as_bytes())
                .unwrap();
            child.wait().unwrap().success()
        };
        assert!(read_from(&key_path).is_err());
        assert!(save("fixture-first"));
        assert!(save("fixture-rotated"));
        assert!(!save("fixture invalid"));
        assert_eq!(read_from(&key_path).unwrap(), "fixture-rotated");
        assert!(!fixture.path().join("project/.secrets").exists());
        for invalid in [
            "",
            "fixture\ninvalid",
            "fixture\0invalid",
            &"a".repeat(4097),
        ] {
            fs::write(&key_path, invalid).unwrap();
            assert!(read_from(&key_path).is_err());
        }
    }
}
