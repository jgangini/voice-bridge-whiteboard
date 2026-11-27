use super::*;
use std::os::windows::fs::MetadataExt;
use std::path::{Component, Prefix};

impl Key {
    pub(super) fn migrated_location(self) -> Result<PathBuf, String> {
        let path = self.location()?;
        let local = path.parent().and_then(Path::parent).ok_or(WINDOWS_ERROR)?;
        let project = std::env::var_os("SONIOX_BRIDGE_ROOT").map(PathBuf::from);
        self.import_legacy(local, project.as_deref())?;
        Ok(path)
    }

    pub(super) fn import_legacy(self, local: &Path, project: Option<&Path>) -> Result<(), String> {
        let destination = local.join(self.filename());
        if destination.try_exists().map_err(|_| WINDOWS_ERROR)? {
            return Ok(());
        }
        let mut candidates = Vec::new();
        match self {
            Self::OpenAi => candidates.push(local.join("CodexVoiceBridge/openai.dpapi")),
            Self::Soniox => {
                if let Some(root) = project {
                    candidates.push(root.join(".secrets/soniox.key"));
                }
                let installed = local.join("Programs/SonioxVoiceBridge");
                if let Some(pointer) = read_legacy(&installed.join("DockerProject.txt"), 4096)?
                    && let Ok(folder) = std::str::from_utf8(&pointer)
                {
                    let folder = Path::new(folder.trim());
                    if regular_local_file(&folder.join("compose.yaml"))? {
                        candidates.push(folder.join(".secrets/soniox.key"));
                    }
                }
                candidates.push(local.join("CodexVoiceBridge/native-settings/soniox.key"));
                candidates.push(installed.join(".secrets/soniox.key"));
            }
        }
        for source in candidates {
            let limit = if matches!(self, Self::OpenAi) {
                MAX_PROTECTED_BYTES
            } else {
                4096
            };
            let Some(mut bytes) = read_legacy(&source, limit)? else {
                continue;
            };
            let mut clear = match self {
                Self::OpenAi => match crypt(&bytes, false) {
                    Ok(value) => value,
                    Err(_) => continue,
                },
                Self::Soniox => std::mem::take(&mut bytes),
            };
            let encrypted = std::str::from_utf8(&clear)
                .ok()
                .map(str::trim)
                .filter(|value| self.valid_key(value))
                .map(|value| crypt(value.as_bytes(), true));
            clear.fill(0);
            if let Some(encrypted) = encrypted {
                return write_protected(&destination, &encrypted?, true);
            }
        }
        Ok(())
    }
}

fn read_legacy(path: &Path, limit: u64) -> Result<Option<Vec<u8>>, String> {
    if !regular_local_file(path)? {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|f| f.take(limit + 1).read_to_end(&mut bytes))
        .map_err(|_| WINDOWS_ERROR)?;
    Ok((!bytes.is_empty() && bytes.len() as u64 <= limit).then_some(bytes))
}

fn regular_local_file(path: &Path) -> Result<bool, String> {
    if !path.is_absolute()
        || !matches!(path.components().next(), Some(Component::Prefix(p))
        if matches!(p.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
        || path.components().any(|p| p == Component::ParentDir)
    {
        return Ok(false);
    }
    let ancestors: Vec<_> = path.ancestors().collect();
    for ancestor in ancestors.into_iter().rev() {
        match fs::symlink_metadata(ancestor) {
            Ok(info)
                if info.file_attributes() & 0x400 != 0 || (ancestor == path && !info.is_file()) =>
            {
                return Ok(false);
            }
            Ok(_) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(false),
            Err(_) => return Err(WINDOWS_ERROR.into()),
        }
    }
    Ok(true)
}
