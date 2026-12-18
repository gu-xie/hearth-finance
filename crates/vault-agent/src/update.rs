//! Stable releases only. The signed message binds the platform and version to the payload.
use anyhow::{ensure, Context, Result};
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::Deserialize;
use std::{fs, path::Path, process::Command, time::Duration};

pub const INTERVAL: Duration = Duration::from_secs(24 * 3600);
const CURRENT: &str = env!("CARGO_PKG_VERSION");
const API: &str = "https://api.github.com/repos/gu-xie/hearth-money/releases/latest";
const BASE: &str = "https://github.com/gu-xie/hearth-money/releases/download";
const LIMIT: usize = 128 * 1024 * 1024;

pub fn current_version() -> &'static str {
    CURRENT
}

/// Removes leftover `.hearth-*` update staging directories next to the current executable.
/// On Windows, the exiting process keeps its renamed previous binary locked until exit, so
/// the newly launched binary cleans up the stale directory on startup.
pub fn cleanup_stale_staging() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(parent) = exe.parent() else {
        return;
    };
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if name_str.starts_with(".hearth-") && entry.path().is_dir() {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

/// Checks whether the current process is installed in a self-updatable layout
/// (macOS `Hearth Vault.app` bundle or Windows `hearth-vault.exe`).
pub fn can_self_update() -> Result<()> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") | ("windows", "x86_64") => {}
        _ => anyhow::bail!("automatic updates are not supported on this platform"),
    }
    if cfg!(target_os = "macos") {
        let exe = std::env::current_exe()?;
        ensure!(
            exe.ends_with("Hearth Vault.app/Contents/MacOS/hearth-vault"),
            "install Hearth Vault.app in Applications first"
        );
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct Release {
    tag_name: String,
    body: Option<String>,
    draft: bool,
    prerelease: bool,
}

fn version(s: &str) -> Result<[u64; 3]> {
    let mut parts = s.split('.');
    let mut result = [0; 3];
    for value in &mut result {
        let part = parts.next().context("missing version component")?;
        *value = part.parse()?;
        ensure!(part == value.to_string(), "invalid version");
    }
    ensure!(parts.next().is_none(), "invalid version");
    Ok(result)
}

impl Release {
    pub fn tag(&self) -> &str {
        &self.tag_name
    }

    pub fn notes(&self) -> String {
        self.body
            .as_deref()
            .unwrap_or("No release notes supplied.")
            .chars()
            .filter(|c| !c.is_control() || *c == '\n')
            .take(8000)
            .collect()
    }

    pub fn newer(&self) -> Result<bool> {
        ensure!(!self.draft && !self.prerelease, "unstable release");
        Ok(version(
            self.tag_name
                .strip_prefix('v')
                .context("missing v prefix")?,
        )? > version(CURRENT)?)
    }

    pub async fn install(&self, restart: bool) -> Result<()> {
        ensure!(self.newer()?, "already up to date");
        let name = match (std::env::consts::OS, std::env::consts::ARCH) {
            ("macos", "aarch64") => "macos-arm64.update",
            ("windows", "x86_64") => "windows-x64.update",
            _ => anyhow::bail!("unsupported update platform"),
        };
        let tag = self.tag();
        let mut response = client()?
            .get(format!("{BASE}/{tag}/{name}"))
            .send()
            .await?
            .error_for_status()?;
        let mut data = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(data.len() + chunk.len() <= LIMIT, "oversized update");
            data.extend_from_slice(&chunk);
        }
        let key = hex::decode(include_str!("../update.pub").trim())?;
        verify(&key, tag, name, &data)?;
        let exe = std::env::current_exe()?;
        let mac = cfg!(target_os = "macos");
        let target = if mac {
            ensure!(
                exe.ends_with("Hearth Vault.app/Contents/MacOS/hearth-vault"),
                "install Hearth Vault.app in Applications first"
            );
            exe.ancestors().nth(3).context("missing app bundle")?
        } else {
            &exe
        };
        let stage = tempfile::Builder::new()
            .prefix(".hearth-")
            .tempdir_in(target.parent().context("missing parent")?)?;
        let candidate = if mac {
            let archive = stage.path().join("update.zip");
            fs::write(&archive, &data[64..])?;
            ensure!(
                Command::new("/usr/bin/ditto")
                    .args(["-x", "-k"])
                    .arg(archive)
                    .arg(stage.path())
                    .status()?
                    .success(),
                "extraction failed"
            );
            let app = stage.path().join("Hearth Vault.app");
            ensure!(
                Command::new("/usr/bin/codesign")
                    .args(["--verify", "--deep", "--strict"])
                    .arg(&app)
                    .status()?
                    .success(),
                "invalid app signature"
            );
            ensure!(
                Command::new("/usr/sbin/spctl")
                    .args(["-a", "-t", "execute"])
                    .arg(&app)
                    .status()?
                    .success(),
                "Gatekeeper rejected update"
            );
            app
        } else {
            let file = stage.path().join("hearth-vault.exe");
            fs::write(&file, &data[64..])?;
            file
        };
        let binary = if mac {
            candidate.join("Contents/MacOS/hearth-vault")
        } else {
            candidate.clone()
        };
        let smoke = Command::new(binary).arg("--smoke-test").output()?;
        ensure!(
            smoke.status.success()
                && String::from_utf8(smoke.stdout)?.trim()
                    == format!("hearth-vault {} ok", &tag[1..]),
            "unexpected update version"
        );
        let previous = stage.path().join("previous");
        let result = replace(target, &candidate, &previous, || {
            if restart {
                if mac {
                    let mut cmd = Command::new("/usr/bin/open");
                    cmd.args(["-n", "-a"]).arg(target);
                    let extra: Vec<_> = std::env::args_os().skip(1).collect();
                    if !extra.is_empty() {
                        cmd.arg("--args").args(extra);
                    }
                    cmd.spawn()?;
                } else {
                    Command::new(&exe)
                        .args(std::env::args_os().skip(1))
                        .spawn()?;
                }
            }
            Ok(())
        });
        if result.is_err() && previous.exists() {
            let recovery = stage.keep();
            return result.with_context(|| {
                format!("Previous installation preserved at {}", recovery.display())
            });
        }
        result
    }
}

fn replace(
    target: &Path,
    candidate: &Path,
    previous: &Path,
    launch: impl FnOnce() -> Result<()>,
) -> Result<()> {
    fs::rename(target, previous)?;
    if let Err(error) = fs::rename(candidate, target) {
        fs::rename(previous, target)?;
        return Err(error.into());
    }
    if let Err(error) = launch() {
        fs::rename(target, candidate)?;
        fs::rename(previous, target)?;
        return Err(error);
    }
    Ok(())
}

fn verify(key: &[u8], tag: &str, name: &str, data: &[u8]) -> Result<()> {
    ensure!(data.len() > 64, "truncated update");
    let (signature, payload) = data.split_at(64);
    let mut message = format!("{tag}/{name}\n").into_bytes();
    message.extend_from_slice(payload);
    UnparsedPublicKey::new(&ED25519, key)
        .verify(&message, signature)
        .map_err(|_| anyhow::anyhow!("invalid update signature"))
}

fn client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .https_only(true)
        .user_agent("Hearth-Vault")
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .build()?)
}

pub async fn check() -> Result<Release> {
    let release: Release = client()?
        .get(API)
        .timeout(Duration::from_secs(15))
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    release.newer()?;
    Ok(release)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    #[test]
    fn stable_versions_only() {
        assert!(version("0.10.0").unwrap() > version("0.9.8").unwrap());
        for bad in ["0.2", "1.0.0-beta", "01.2.3", "1.2.3/other"] {
            assert!(version(bad).is_err());
        }
    }

    #[test]
    fn binds_tag_platform_and_content() {
        let pair = Ed25519KeyPair::from_seed_unchecked(&[4; 32]).unwrap();
        let key = pair.public_key().as_ref();
        let mut bytes = pair.sign(b"v1.0.0/mac\napp").as_ref().to_vec();
        bytes.extend_from_slice(b"app");
        verify(key, "v1.0.0", "mac", &bytes).unwrap();
        assert!(verify(key, "v1.0.1", "mac", &bytes).is_err());
        assert!(verify(key, "v1.0.0", "win", &bytes).is_err());
        bytes[65] ^= 1;
        assert!(verify(key, "v1.0.0", "mac", &bytes).is_err());
    }

    #[test]
    fn installs_and_launches_a_staged_executable() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("current.exe");
        let candidate = dir.path().join("new.exe");
        fs::copy(std::env::current_exe().unwrap(), &candidate).unwrap();
        fs::write(&target, "old").unwrap();
        replace(&target, &candidate, &dir.path().join("previous"), || {
            ensure!(
                Command::new(&target)
                    .arg("--list")
                    .output()?
                    .status
                    .success(),
                "launch failed"
            );
            Ok(())
        })
        .unwrap();
        assert!(!candidate.exists());
    }

    #[test]
    fn launch_failure_restores_previous_install() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("current");
        let candidate = dir.path().join("new");
        fs::write(&target, "old").unwrap();
        fs::write(&candidate, "new").unwrap();
        assert!(replace(
            &target,
            &candidate,
            &dir.path().join("previous"),
            || anyhow::bail!("failed")
        )
        .is_err());
        assert_eq!(fs::read_to_string(target).unwrap(), "old");
    }
}
