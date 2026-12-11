use crate::{Problem, Result};
use axum::http::StatusCode;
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
        if !self.tracked().await?.iter().any(|tracked| tracked == file) {
            return Err(Problem::missing("Choose a tracked file."));
        }
        self.read(file).await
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

struct Change {
    id: Uuid,
    file: String,
    before: String,
    next: String,
}

#[derive(Default)]
pub struct Changes {
    queue: VecDeque<Change>,
}

impl Changes {
    pub fn insert(&mut self, file: String, before: String, next: String) -> Uuid {
        if self.queue.len() == PROPOSAL_LIMIT {
            self.queue.pop_front();
        }
        let id = Uuid::new_v4();
        self.queue.push_back(Change {
            id,
            file,
            before,
            next,
        });
        id
    }

    pub async fn apply(&mut self, project: &Project, id: Uuid) -> Result<String> {
        let index = self
            .queue
            .iter()
            .position(|change| change.id == id)
            .ok_or_else(|| Problem::missing("Generate a new proposal."))?;
        let change = &self.queue[index];
        let conflict = || {
            Problem(
                StatusCode::CONFLICT,
                "The file changed. Generate a new proposal.",
            )
        };
        let current = project.source(&change.file).await?;
        if current.content != change.before {
            return Err(conflict());
        }

        let mut temp = NamedTempFile::new_in(current.path.parent().unwrap_or(Path::new(".")))
            .map_err(Problem::internal)?;
        temp.write_all(change.next.as_bytes())
            .map_err(Problem::internal)?;
        temp.as_file()
            .set_permissions(current.permissions)
            .map_err(Problem::internal)?;
        if project.read(&change.file).await?.content != change.before {
            return Err(conflict());
        }
        temp.persist(current.path).map_err(Problem::internal)?;
        let next = change.next.clone();
        self.queue.remove(index);
        Ok(next)
    }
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
