use crate::{Problem, Result, VERSION};
use axum::{
    extract::{Json, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
};
use reqwest::{redirect::Policy, Client};
use serde::{Deserialize, Serialize};
use sigstore_trust_root::{TrustedRoot, SIGSTORE_PRODUCTION_TRUSTED_ROOT};
use sigstore_verify::{
    types::{Bundle, Sha256Hash},
    VerificationPolicy, Verifier,
};
use std::{path::Path, sync::Arc, time::Duration};
use tokio::sync::Mutex;

const RELEASES: &str = "https://github.com/meradarius299/AgentDock-IDE/releases";
const SIGNER: &str =
    "https://github.com/meradarius299/AgentDock-IDE/.github/workflows/release.yml@refs/heads/main";
const ISSUER: &str = "https://token.actions.githubusercontent.com";
const METADATA_LIMIT: usize = 96 * 1024;
const PACKAGE_LIMIT: usize = 128 * 1024 * 1024;

#[derive(Clone)]
pub struct Updater {
    client: Client,
    download: Arc<Mutex<()>>,
}

impl Updater {
    pub fn new() -> std::result::Result<Self, reqwest::Error> {
        Ok(Self {
            client: Client::builder()
                .https_only(true)
                .timeout(Duration::from_secs(60))
                .redirect(Policy::custom(|redirect| {
                    if redirect.previous().len() >= 4 {
                        return redirect.error("Too many update redirects");
                    }
                    if redirect.url().scheme() == "https"
                        && redirect.url().port().is_none()
                        && matches!(
                            redirect.url().host_str(),
                            Some(
                                "github.com"
                                    | "release-assets.githubusercontent.com"
                                    | "objects.githubusercontent.com"
                            )
                        )
                    {
                        redirect.follow()
                    } else {
                        redirect.error("Untrusted update redirect")
                    }
                }))
                .build()?,
            download: Arc::new(Mutex::new(())),
        })
    }

    async fn get(&self, url: &str, limit: usize) -> Result<Option<Vec<u8>>> {
        let mut response = self.client.get(url).send().await.map_err(update_error)?;
        if response.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if response.status() != StatusCode::OK {
            return Err(update_error(response.status()));
        }
        if response
            .content_length()
            .is_some_and(|size| size > limit as u64)
        {
            return Err(update_error("Update download exceeded its size limit"));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(update_error)? {
            if chunk.len() > limit - bytes.len() {
                return Err(update_error("Update download exceeded its size limit"));
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(Some(bytes))
    }

    async fn required(&self, url: &str, limit: usize) -> Result<Vec<u8>> {
        self.get(url, limit)
            .await?
            .ok_or_else(|| update_error("A signed update file is missing"))
    }

    async fn manifest(&self) -> Result<Manifest> {
        let data = match self
            .get(
                &format!("{RELEASES}/latest/download/latest.json"),
                METADATA_LIMIT,
            )
            .await?
        {
            Some(data) => data,
            None => {
                self.required(
                    &format!("{RELEASES}/download/v0.3.1/latest.json"),
                    METADATA_LIMIT,
                )
                .await?
            }
        };
        let manifest: Manifest = serde_json::from_slice(&data).map_err(update_error)?;
        if manifest.schema != 1 || numeric_version(&manifest.version).is_none() {
            return Err(update_error("Unsupported signed update manifest"));
        }
        let bundle = self
            .required(
                &format!("{RELEASES}/download/v{}/latest.json.sig", manifest.version),
                METADATA_LIMIT,
            )
            .await?;
        verify(&data, &bundle).map_err(update_error)?;
        Ok(manifest)
    }
}

#[derive(Deserialize)]
struct Manifest {
    schema: u32,
    version: String,
    packages: Vec<Package>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Package {
    name: String,
    size: usize,
    #[serde(skip_serializing)]
    sha256: String,
}

impl Package {
    fn supported(&self) -> bool {
        if self.size == 0
            || self.size > PACKAGE_LIMIT
            || self.name.len() > 96
            || !self.name.to_ascii_lowercase().starts_with("agentdock")
            || !self
                .name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        {
            return false;
        }
        let Some((_, extension)) = self.name.rsplit_once('.') else {
            return false;
        };
        (cfg!(all(target_os = "windows", target_arch = "x86_64"))
            && matches!(extension, "msi" | "exe"))
            || (cfg!(all(target_os = "linux", target_arch = "x86_64"))
                && matches!(extension, "rpm" | "deb" | "AppImage"))
    }
}

#[derive(Deserialize)]
pub struct Download {
    version: String,
    name: String,
}

fn numeric_version(version: &str) -> Option<[u32; 3]> {
    let parts: [&str; 3] = version.split('.').collect::<Vec<_>>().try_into().ok()?;
    let mut result = [0; 3];
    for (number, part) in result.iter_mut().zip(parts) {
        *number = part.parse().ok()?;
        if number.to_string() != part {
            return None;
        }
    }
    Some(result)
}

fn newer(version: &str) -> bool {
    numeric_version(version)
        .zip(numeric_version(VERSION))
        .is_some_and(|(available, current)| available > current)
}

fn verify(
    data: &[u8],
    signature: &[u8],
) -> std::result::Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let bundle: Bundle = serde_json::from_slice(signature)?;
    let trusted = TrustedRoot::from_json(SIGSTORE_PRODUCTION_TRUSTED_ROOT)?;
    Verifier::new(&trusted)?.verify(data, &bundle, &VerificationPolicy::new(SIGNER, ISSUER))?;
    Ok(())
}

pub fn verify_file(
    path: &Path,
) -> std::result::Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let mut signature = path.as_os_str().to_os_string();
    signature.push(".sig");
    verify(&std::fs::read(path)?, &std::fs::read(signature)?)
}

fn update_error(error: impl std::fmt::Display) -> Problem {
    eprintln!("AgentDock update: {error}");
    Problem(
        StatusCode::BAD_GATEWAY,
        "Could not verify the published update.",
    )
}

pub async fn check(State(app): State<crate::App>) -> Result<Json<serde_json::Value>> {
    let manifest = app.updater.manifest().await?;
    let packages: Vec<_> = manifest
        .packages
        .into_iter()
        .filter(Package::supported)
        .collect();
    let available = (newer(&manifest.version) && !packages.is_empty()).then_some(manifest.version);
    Ok(Json(
        serde_json::json!({"version": available, "packages": packages}),
    ))
}

pub async fn download(
    State(app): State<crate::App>,
    Json(request): Json<Download>,
) -> Result<Response> {
    let _transfer = app.updater.download.try_lock().map_err(|_| {
        Problem(
            StatusCode::CONFLICT,
            "An update download is already running.",
        )
    })?;
    let manifest = app.updater.manifest().await?;
    if request.version != manifest.version || !newer(&manifest.version) {
        return Err(Problem::bad("Check again for the current update."));
    }
    let package = manifest
        .packages
        .iter()
        .find(|item| item.name == request.name && item.supported())
        .ok_or_else(|| Problem::bad("Choose one of the packages in the signed update manifest."))?;
    let url = format!("{RELEASES}/download/v{}/{}", manifest.version, package.name);
    let data = app.updater.required(&url, package.size).await?;
    let expected = Sha256Hash::from_hex(&package.sha256).map_err(update_error)?;
    if data.len() != package.size
        || ring::digest::digest(&ring::digest::SHA256, &data).as_ref() != expected.as_bytes()
    {
        return Err(update_error("Update package does not match the manifest"));
    }
    let signature = app
        .updater
        .required(&format!("{url}.sig"), METADATA_LIMIT)
        .await?;
    verify(&data, &signature).map_err(update_error)?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream".into()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{}\"", package.name),
            ),
        ],
        data,
    )
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_are_canonical_and_ordered_numerically() {
        assert!(numeric_version("0.10.0") > numeric_version("0.9.9"));
        for invalid in ["0.03.1", "0.3.1-beta", "0.3.1/other", "0.3.1.0", "0.+3.1"] {
            assert!(numeric_version(invalid).is_none(), "{invalid}");
        }
    }

    #[test]
    fn update_names_cannot_escape_the_release_directory() {
        for name in [
            "AgentDock/../bad.msi",
            "AgentDock%2Fbad.rpm",
            "AgentDock\r\nbad.deb",
        ] {
            assert!(!Package {
                name: name.into(),
                size: 1,
                sha256: String::new()
            }
            .supported());
        }
        assert!(verify(b"unsigned", b"{}").is_err());
    }
}
