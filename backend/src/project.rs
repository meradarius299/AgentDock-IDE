use crate::{Problem, Result};
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashSet, VecDeque},
    fs::Permissions,
    io::{self, Write},
    path::{Path, PathBuf},
};
use tempfile::{NamedTempFile, TempDir};
use tokio::{fs, process::Command};
use uuid::Uuid;

const FILE_LIMIT: usize = 160_000;
const PROPOSAL_LIMIT: usize = 24;

pub struct Project {
    pub root: PathBuf,
}

pub struct Source {
    path: PathBuf,
    permissions: Permissions,
    pub content: String,
}

impl Project {
    pub async fn open(path: PathBuf) -> io::Result<Self> {
        let output = Command::new("git")
            .current_dir(path)
            .args(["rev-parse", "--show-toplevel"])
            .output()
            .await?;
        if !output.status.success() {
            return Err(io::Error::other(
                "Choose a directory inside a Git repository.",
            ));
        }
        let root = String::from_utf8_lossy(&output.stdout);
        let root = fs::canonicalize(root.trim_end_matches(['\r', '\n'])).await?;
        Ok(Self { root })
    }

    pub async fn branch(&self) -> Result<String> {
        let output = Command::new("git")
            .current_dir(&self.root)
            .args(["branch", "--show-current"])
            .output()
            .await
            .map_err(Problem::internal)?;
        if !output.status.success() {
            return Err(Problem::internal(String::from_utf8_lossy(&output.stderr)));
        }
        let name = String::from_utf8_lossy(&output.stdout);
        let name = name.trim_end_matches(['\r', '\n']);
        Ok(if name.is_empty() {
            "Detached HEAD".into()
        } else {
            name.into()
        })
    }

    pub async fn git_status(&self) -> Result<String> {
        let output = Command::new("git")
            .current_dir(&self.root)
            .args(["-c", "color.status=false", "status", "--short", "--branch"])
            .output()
            .await
            .map_err(Problem::internal)?;
        if !output.status.success() {
            return Err(Problem::internal(String::from_utf8_lossy(&output.stderr)));
        }
        Ok(String::from_utf8_lossy(&output.stdout).into())
    }

    pub async fn tracked(&self) -> Result<Vec<String>> {
        let output = Command::new("git")
            .current_dir(&self.root)
            .args(["ls-files", "-z"])
            .output()
            .await
            .map_err(Problem::internal)?;
        if !output.status.success() {
            return Err(Problem::internal(String::from_utf8_lossy(&output.stderr)));
        }
        let mut seen = HashSet::new();
        Ok(output
            .stdout
            .split(|byte| *byte == 0)
            .filter_map(|bytes| std::str::from_utf8(bytes).ok())
            .filter(|file| !file.is_empty() && seen.insert(*file))
            .map(String::from)
            .collect())
    }

    pub async fn source(&self, file: &str) -> Result<Source> {
        self.sources(&[file])
            .await?
            .pop()
            .ok_or_else(|| Problem::missing("Choose a tracked file."))
    }

    pub async fn sources(&self, files: &[&str]) -> Result<Vec<Source>> {
        let tracked: HashSet<_> = self.tracked().await?.into_iter().collect();
        let mut sources = Vec::new();
        for &file in files {
            if !tracked.contains(file) {
                return Err(Problem::missing("Choose a tracked file."));
            }
            sources.push(self.read(file).await?);
        }
        Ok(sources)
    }

    async fn read(&self, file: &str) -> Result<Source> {
        let path = self.root.join(file);
        let actual = fs::canonicalize(&path)
            .await
            .map_err(|_| Problem::missing("This file is unavailable."))?;
        if actual != path || !actual.starts_with(&self.root) {
            return Err(Problem::bad(
                "Only regular files inside the repository are supported.",
            ));
        }
        let meta = fs::metadata(&actual).await.map_err(Problem::internal)?;
        if !meta.is_file() || meta.len() > FILE_LIMIT as u64 {
            return Err(Problem::bad("Choose a text file under 160 KB."));
        }
        let bytes = fs::read(&actual).await.map_err(Problem::internal)?;
        let content =
            String::from_utf8(bytes).map_err(|_| Problem::bad("This file is not UTF-8 text."))?;
        validate_text(&content)?;
        Ok(Source {
            path,
            permissions: meta.permissions(),
            content,
        })
    }

    pub async fn diff(&self, before: &str, after: &str) -> Result<String> {
        let temp = TempDir::new()
            .or_else(|_| TempDir::new_in(&self.root))
            .map_err(Problem::internal)?;
        fs::write(temp.path().join("before"), before)
            .await
            .map_err(Problem::internal)?;
        fs::write(temp.path().join("after"), after)
            .await
            .map_err(Problem::internal)?;
        let output = Command::new("git")
            .current_dir(temp.path())
            .args([
                "diff",
                "--no-index",
                "--no-ext-diff",
                "--no-textconv",
                "--no-color",
                "--",
                "before",
                "after",
            ])
            .output()
            .await
            .map_err(Problem::internal)?;
        if !matches!(output.status.code(), Some(0 | 1)) {
            return Err(Problem::internal(String::from_utf8_lossy(&output.stderr)));
        }
        String::from_utf8(output.stdout).map_err(Problem::internal)
    }
}

pub fn validate_text(text: &str) -> Result<()> {
    if text.len() > FILE_LIMIT || text.contains('\0') {
        return Err(Problem::bad("Expected UTF-8 text under 160 KB."));
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
pub struct FileEdit {
    pub file: String,
    pub content: String,
}

pub struct Change {
    pub file: String,
    pub before: String,
    pub next: String,
}

#[derive(Default)]
pub struct Changes {
    queue: VecDeque<(Uuid, Vec<Change>)>,
}

impl Changes {
    pub fn insert(&mut self, files: Vec<Change>) -> Result<Uuid> {
        if self.queue.len() == PROPOSAL_LIMIT {
            return Err(Problem(
                StatusCode::CONFLICT,
                "Accept or discard an existing proposal before creating another.",
            ));
        }
        let id = Uuid::new_v4();
        self.queue.push_back((id, files));
        Ok(id)
    }

    pub fn discard(&mut self, id: Uuid) {
        self.queue.retain(|(candidate, _)| *candidate != id);
    }

    pub async fn verification_edits(&self, project: &Project, id: Uuid) -> Result<Vec<FileEdit>> {
        let (_, changes) = self
            .queue
            .iter()
            .find(|(candidate, _)| *candidate == id)
            .ok_or_else(|| Problem::missing("Generate a new proposal."))?;
        let paths: Vec<_> = changes.iter().map(|change| change.file.as_str()).collect();
        let sources = project.sources(&paths).await?;
        changes
            .iter()
            .zip(sources)
            .map(|(change, source)| {
                if source.content != change.before {
                    return Err(Problem(
                        StatusCode::CONFLICT,
                        "A file changed. Generate a new proposal.",
                    ));
                }
                Ok(FileEdit {
                    file: change.file.clone(),
                    content: change.next.clone(),
                })
            })
            .collect()
    }

    pub async fn apply(
        &mut self,
        project: &Project,
        id: Uuid,
        single: bool,
    ) -> Result<Vec<FileEdit>> {
        let index = self
            .queue
            .iter()
            .position(|(candidate, _)| *candidate == id)
            .ok_or_else(|| Problem::missing("Generate a new proposal."))?;
        let changes = &self.queue[index].1;
        if single && changes.len() != 1 {
            return Err(Problem::bad(
                "Use the agent review to apply multiple files.",
            ));
        }
        let conflict = || {
            Problem(
                StatusCode::CONFLICT,
                "A file changed. Generate a new proposal.",
            )
        };
        let paths: Vec<_> = changes.iter().map(|change| change.file.as_str()).collect();
        let current = project.sources(&paths).await?;
        let mut prepared = Vec::with_capacity(changes.len());

        // Stage every replacement and its backup before changing the working tree.
        for (change, source) in changes.iter().zip(current) {
            if source.content != change.before {
                return Err(conflict());
            }
            let replacement = prepare_file(&source, &change.next)?;
            let backup = prepare_file(&source, &change.before)?;
            prepared.push((source.path, replacement, backup));
        }
        for change in changes {
            if project.read(&change.file).await?.content != change.before {
                return Err(conflict());
            }
        }

        let mut completed: Vec<(PathBuf, NamedTempFile)> = Vec::with_capacity(changes.len());
        for (path, replacement, backup) in prepared {
            if let Err(error) = replacement.persist(&path) {
                let mut rollback_failed = false;
                for (path, backup) in completed.into_iter().rev() {
                    if let Err(error) = backup.persist(path) {
                        rollback_failed = true;
                        eprintln!("Could not restore file: {error}");
                    }
                }
                if rollback_failed {
                    eprintln!("Could not apply proposal: {error}");
                    return Err(Problem(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "The proposal could not be fully restored. Check your working tree.",
                    ));
                }
                return Err(Problem::internal(error));
            }
            completed.push((path, backup));
        }
        let (_, changes) = self
            .queue
            .remove(index)
            .expect("proposal index is still valid");
        Ok(changes
            .into_iter()
            .map(|change| FileEdit {
                file: change.file,
                content: change.next,
            })
            .collect())
    }
}

fn prepare_file(source: &Source, content: &str) -> Result<NamedTempFile> {
    let mut temp = NamedTempFile::new_in(source.path.parent().unwrap_or(Path::new(".")))
        .map_err(Problem::internal)?;
    temp.write_all(content.as_bytes())
        .map_err(Problem::internal)?;
    temp.as_file()
        .set_permissions(source.permissions.clone())
        .map_err(Problem::internal)?;
    Ok(temp)
}

extern "C" {
    fn agentdock_count_changes(
        data: *const u8,
        length: usize,
        added: *mut usize,
        removed: *mut usize,
    );
}

pub fn count_changes(diff: &str) -> (usize, usize) {
    let (mut added, mut removed) = (0, 0);
    // The UTF-8 bytes live through the call and the C++ routine writes to
    // both initialized counters without retaining any pointers.
    unsafe { agentdock_count_changes(diff.as_ptr(), diff.len(), &mut added, &mut removed) };
    (added, removed)
}

#[cfg(test)]
mod tests {
    use super::count_changes;

    #[test]
    fn counts_changes_inside_hunks_only() {
        let patch = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1,2 @@\n-old\n+new\n++++ code\n";
        assert_eq!(count_changes(patch), (2, 1));
        assert_eq!(count_changes(""), (0, 0));
    }
}
