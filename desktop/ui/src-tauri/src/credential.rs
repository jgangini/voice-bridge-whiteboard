use std::fs::{self, File};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::LocalFree;
use windows_sys::Win32::Security::Cryptography::{
    CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
};
mod legacy;

#[derive(Clone, Copy)]
pub(super) enum Key {
    OpenAi,
    Soniox,
}

impl Key {
    fn filename(self) -> &'static str {
        match self {
            Self::OpenAi => "VoiceBridgeWhiteboard/openai.dpapi",
            Self::Soniox => "VoiceBridgeWhiteboard/soniox.dpapi",
        }
    }

    fn location(self) -> Result<PathBuf, String> {
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .map(|path| path.join(self.filename()))
            .ok_or_else(|| WINDOWS_ERROR.into())
    }

    fn valid_key(self, value: &str) -> bool {
        let (prefix, minimum) = match self {
            Self::OpenAi => ("sk-", 12),
            Self::Soniox => ("snx_proj_", 1),
        };
        value.strip_prefix(prefix).is_some_and(|suffix| {
            suffix.len() >= minimum
                && value.len() <= 4096
                && suffix.bytes().all(|byte| {
                    byte.is_ascii_alphanumeric()
                        || matches!(byte, b'-' | b'_')
                        || matches!(self, Self::Soniox) && matches!(byte, b'.' | b'~')
                })
        })
    }

    pub(super) fn saved_label(self) -> Result<Option<String>, String> {
        self.saved_label_at(&self.migrated_location()?)
    }

    fn saved_label_at(self, path: &Path) -> Result<Option<String>, String> {
        self.read_optional_at(path)
            .map(|key| key.map(|value| format!("{}••••", &value[..11.min(value.len() - 1)])))
    }

    pub(super) fn store(self, value: &str) -> Result<(), String> {
        self.store_at(&self.location()?, value)
    }

    fn store_at(self, path: &Path, value: &str) -> Result<(), String> {
        let key = value.trim();
        if value.len() > 4096 || !self.valid_key(key) {
            return Err("Enter a valid API key.".into());
        }
        write_protected(path, &crypt(key.as_bytes(), true)?, false)
    }

    pub(super) fn remove(self) -> Result<(), String> {
        write_protected(&self.location()?, REMOVED, false)
    }

    pub(super) fn read(self) -> Result<String, String> {
        self.read_at(&self.migrated_location()?)
    }

    fn read_at(self, path: &Path) -> Result<String, String> {
        self.read_optional_at(path)?
            .ok_or_else(|| "Save the API key in Settings first.".into())
    }

    fn read_optional_at(self, path: &Path) -> Result<Option<String>, String> {
        let file = match File::open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(WINDOWS_ERROR.into()),
        };
        let mut encrypted = Vec::new();
        file.take(MAX_PROTECTED_BYTES + 1)
            .read_to_end(&mut encrypted)
            .map_err(|_| WINDOWS_ERROR)?;
        if encrypted == REMOVED {
            return Ok(None);
        }
        if encrypted.is_empty() || encrypted.len() as u64 > MAX_PROTECTED_BYTES {
            return Err(WINDOWS_ERROR.into());
        }
        let clear = crypt(&encrypted, false)?;
        String::from_utf8(clear)
            .ok()
            .filter(|value| self.valid_key(value))
            .map(Some)
            .ok_or_else(|| WINDOWS_ERROR.into())
    }
}

// Removal and migration compete for the same path. A no-clobber import cannot resurrect a removed key.
const REMOVED: &[u8] = b"whiteboard-key-removed-v1";
const MAX_PROTECTED_BYTES: u64 = 16_384;
const WINDOWS_ERROR: &str = "Could not access the Windows-protected API key.";

fn write_protected(path: &Path, bytes: &[u8], import: bool) -> Result<(), String> {
    let result = (|| {
        let directory = path.parent().expect("the credential has a host directory");
        fs::create_dir_all(directory)?;
        let mut temp = tempfile::NamedTempFile::new_in(directory)?;
        temp.write_all(bytes)?;
        if import {
            match temp.persist_noclobber(path) {
                Ok(_) => {}
                Err(e) if e.error.kind() == ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e.error),
            }
        } else {
            temp.persist(path)?;
        }
        Ok::<_, std::io::Error>(())
    })();
    result.map_err(|_| WINDOWS_ERROR.into())
}

fn crypt(input: &[u8], encrypt: bool) -> Result<Vec<u8>, String> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // DPAPI borrows the input for this call and allocates output with LocalAlloc.
    let status = unsafe {
        if encrypt {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if status == 0 || output.pbData.is_null() {
        return Err(WINDOWS_ERROR.into());
    }
    let bytes = unsafe {
        let output_bytes = std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize);
        let bytes = output_bytes.to_vec();
        if !encrypt {
            output_bytes.fill(0);
        }
        LocalFree(output.pbData.cast());
        bytes
    };
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Output, Stdio};

    fn preview_vault(root: &Path, action: &str, key: Option<&str>) -> Output {
        preview_provider(root, "openai", action, key)
    }

    fn preview_provider(root: &Path, provider: &str, action: &str, key: Option<&str>) -> Output {
        let script =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../scripts/preview-credential.ps1");
        let mut child = Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
            ])
            .arg(script)
            .arg(action)
            .arg(provider)
            .env("LOCALAPPDATA", root)
            .env("SONIOX_BRIDGE_ROOT", root.join("project"))
            .stdin(if key.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        if let Some(value) = key {
            child
                .stdin
                .take()
                .unwrap()
                .write_all(value.as_bytes())
                .unwrap();
        }
        child.wait_with_output().unwrap()
    }

    #[test]
    fn browser_and_desktop_share_a_windows_user_credential() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(Key::OpenAi.filename());
        let absent = preview_vault(root.path(), "label", None);
        assert!(absent.status.success());
        assert!(absent.stdout.is_empty());
        let saved = preview_vault(root.path(), "save", Some("sk-fixture-preview"));
        assert!(saved.status.success());
        assert_eq!(saved.stdout, b"true");
        assert_eq!(Key::OpenAi.read_at(&path).unwrap(), "sk-fixture-preview");
        assert_eq!(
            Key::OpenAi.saved_label_at(&path).unwrap().as_deref(),
            Some("sk-fixture-••••")
        );

        Key::OpenAi.store_at(&path, "sk-project-desktop").unwrap();
        let label = preview_vault(root.path(), "label", None);
        assert!(label.status.success());
        assert_eq!(label.stdout, "sk-project-••••".as_bytes());
        let updated = preview_vault(root.path(), "read", None);
        assert!(updated.status.success());
        assert_eq!(updated.stdout, b"sk-project-desktop");
        let removed = preview_vault(root.path(), "remove", None);
        assert!(removed.status.success());
        assert!(removed.stdout.is_empty());
        assert_eq!(fs::read(&path).unwrap(), REMOVED);
        assert_eq!(Key::OpenAi.saved_label_at(&path).unwrap(), None);
    }

    #[test]
    fn preview_and_native_recover_both_keys_then_keep_edits_and_removal_independent() {
        for preview_first in [false, true] {
            let fixture = tempfile::tempdir().unwrap();
            let local = fixture.path();
            let old_openai = local.join("CodexVoiceBridge/openai.dpapi");
            Key::OpenAi
                .store_at(&old_openai, "sk-fictional-original")
                .unwrap();
            let old_soniox = local.join("CodexVoiceBridge/native-settings/soniox.key");
            fs::create_dir_all(old_soniox.parent().unwrap()).unwrap();
            fs::write(&old_soniox, "snx_proj_fictional").unwrap();
            for (key, provider, original, replacement) in [
                (
                    Key::OpenAi,
                    "openai",
                    "sk-fictional-original",
                    "sk-fictional-replacement",
                ),
                (
                    Key::Soniox,
                    "soniox",
                    "snx_proj_fictional",
                    "snx_proj_replacement",
                ),
            ] {
                let path = local.join(key.filename());
                if preview_first {
                    let label = preview_provider(local, provider, "label", None);
                    assert!(label.status.success());
                    assert!(String::from_utf8(label.stdout).unwrap().ends_with("••••"));
                } else {
                    key.import_legacy(local, None).unwrap();
                }
                assert_eq!(key.read_at(&path).unwrap(), original);
                assert!(
                    !fs::read(&path)
                        .unwrap()
                        .windows(original.len())
                        .any(|w| w == original.as_bytes())
                );
                key.store_at(&path, replacement).unwrap();
                key.import_legacy(local, None).unwrap();
                assert_eq!(key.read_at(&path).unwrap(), replacement);
                assert!(
                    preview_provider(local, provider, "remove", None)
                        .status
                        .success()
                );
                key.import_legacy(local, None).unwrap();
                let label = preview_provider(local, provider, "label", None);
                assert!(label.status.success() && label.stdout.is_empty());
                assert!(key.read_optional_at(&path).unwrap().is_none());
                key.store_at(&path, replacement).unwrap();
                assert_eq!(key.read_at(&path).unwrap(), replacement);
            }
            assert_eq!(
                fs::read_to_string(old_soniox).unwrap(),
                "snx_proj_fictional"
            );
            assert_eq!(
                Key::OpenAi.read_at(&old_openai).unwrap(),
                "sk-fictional-original"
            );
        }
    }

    #[test]
    fn unsupported_legacy_data_leaves_migration_retryable_and_org_keys_are_never_imported() {
        let fixture = tempfile::tempdir().unwrap();
        let local = fixture.path();
        let old = local.join("CodexVoiceBridge");
        fs::create_dir_all(old.join("native-settings")).unwrap();
        fs::write(old.join("openai.dpapi"), b"invalid DPAPI blob").unwrap();
        fs::write(old.join("native-settings/soniox.key"), b"snx_org_fixture").unwrap();
        fs::write(old.join("soniox-balance.key"), b"snx_org_other_fixture").unwrap();
        for (key, provider) in [(Key::OpenAi, "openai"), (Key::Soniox, "soniox")] {
            key.import_legacy(local, None).unwrap();
            let label = preview_provider(local, provider, "label", None);
            assert!(label.status.success() && label.stdout.is_empty());
            assert!(!local.join(key.filename()).exists());
        }
        let project = local.join("project");
        fs::create_dir_all(project.join(".secrets")).unwrap();
        fs::write(project.join(".secrets/soniox.key"), b"snx_proj_custom").unwrap();
        Key::Soniox.import_legacy(local, Some(&project)).unwrap();
        assert_eq!(
            Key::Soniox
                .read_at(&local.join(Key::Soniox.filename()))
                .unwrap(),
            "snx_proj_custom"
        );
        Key::OpenAi
            .store_at(&old.join("openai.dpapi"), "sk-recoverable-fiction")
            .unwrap();
        assert!(preview_vault(local, "label", None).status.success());
        assert_eq!(
            Key::OpenAi
                .read_at(&local.join(Key::OpenAi.filename()))
                .unwrap(),
            "sk-recoverable-fiction"
        );
    }

    #[test]
    fn both_hosts_recognize_the_previous_installer_docker_project() {
        for preview_first in [false, true] {
            let fixture = tempfile::tempdir().unwrap();
            let local = fixture.path();
            let installed = local.join("Programs/SonioxVoiceBridge");
            let docker = local.join("docker-worktree");
            fs::create_dir_all(&installed).unwrap();
            fs::create_dir_all(docker.join(".secrets")).unwrap();
            fs::write(
                installed.join("DockerProject.txt"),
                docker.to_str().unwrap(),
            )
            .unwrap();
            fs::write(docker.join("compose.yaml"), "services: {}").unwrap();
            fs::write(
                docker.join(".secrets/soniox.key"),
                "snx_proj_docker_fixture",
            )
            .unwrap();
            if preview_first {
                assert!(
                    preview_provider(local, "soniox", "label", None)
                        .status
                        .success()
                );
            } else {
                Key::Soniox.import_legacy(local, None).unwrap();
            }
            let path = local.join(Key::Soniox.filename());
            assert_eq!(
                Key::Soniox.read_at(&path).unwrap(),
                "snx_proj_docker_fixture"
            );
        }
    }

    #[test]
    fn project_key_is_isolated_and_cannot_be_used_as_an_openai_credential() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(Key::Soniox.filename());
        let key = "snx_proj_fixture-1234";
        Key::Soniox.store_at(&path, key).unwrap();
        assert_eq!(Key::Soniox.read_at(&path).unwrap(), key);
        assert!(Key::OpenAi.read_at(&path).is_err());
        assert!(Key::Soniox.store_at(&path, "sk-fixture-example").is_err());
        assert!(
            Key::OpenAi
                .saved_label_at(&dir.path().join(Key::OpenAi.filename()))
                .unwrap()
                .is_none()
        );
        assert_ne!(Key::Soniox.saved_label_at(&path).unwrap().unwrap(), key);
    }

    #[test]
    fn credential_is_protected_and_rotation_preserves_a_valid_key_after_invalid_input() {
        let fixture = tempfile::tempdir().unwrap();
        let path = fixture.path().join(Key::OpenAi.filename());
        let original = "sk-fixture-original";
        let rotated = "sk-fixture-rotated";
        assert!(Key::OpenAi.read_at(&path).is_err());
        Key::OpenAi.store_at(&path, original).unwrap();
        assert!(
            !fs::read(&path)
                .unwrap()
                .windows(original.len())
                .any(|part| part == original.as_bytes())
        );
        assert_eq!(Key::OpenAi.read_at(&path).unwrap(), original);
        Key::OpenAi.store_at(&path, rotated).unwrap();
        assert!(
            Key::OpenAi
                .store_at(&path, "sk-fixture-invalid password")
                .is_err()
        );
        assert_eq!(Key::OpenAi.read_at(&path).unwrap(), rotated);
    }
}
