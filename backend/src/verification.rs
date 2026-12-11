use crate::{
    project::{FileEdit, Project},
    Problem, Result,
};
use serde::{Deserialize, Serialize};
use std::{path::Path, process::Stdio, time::Duration};
use tempfile::TempDir;
use tokio::{
    fs,
    io::{AsyncRead, AsyncReadExt},
    process::Command,
    time::timeout,
};

#[derive(Deserialize)]
pub struct Check {
    name: String,
    command: Vec<String>,
}

#[derive(Serialize)]
pub struct CheckResult {
    name: String,
    passed: bool,
    output: String,
}

pub async fn snapshot(project: &Project, edits: &[FileEdit]) -> Result<TempDir> {
    let snapshot = TempDir::new()
        .or_else(|_| TempDir::new_in(&project.root))
        .map_err(Problem::internal)?;
    for file in project.tracked().await? {
        let source = project.root.join(&file);
        let Ok(resolved) = fs::canonicalize(&source).await else {
            continue;
        };
        if resolved != source || !resolved.starts_with(&project.root) {
            continue;
        }
        let metadata = fs::metadata(&source).await.map_err(Problem::internal)?;
        if !metadata.is_file() {
            continue;
        }
        let target = snapshot.path().join(&file);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)
                .await
                .map_err(Problem::internal)?;
        }
        fs::copy(source, target).await.map_err(Problem::internal)?;
    }
    for edit in edits {
        fs::write(snapshot.path().join(&edit.file), &edit.content)
            .await
            .map_err(Problem::internal)?;
    }
    Ok(snapshot)
}

pub async fn run(snapshot: TempDir, checks: Vec<Check>) -> Result<Vec<CheckResult>> {
    if checks.is_empty()
        || checks.len() > 3
        || checks.iter().any(|check| {
            !matches!(check.name.as_str(), "Build" | "Tests" | "Sanitizers")
                || check.command.is_empty()
                || check.command.len() > 32
                || check.command[0].trim().is_empty()
                || check
                    .command
                    .iter()
                    .any(|arg| arg.len() > 1024 || arg.contains('\0'))
        })
    {
        return Err(Problem::bad(
            "Configure up to three valid verification commands.",
        ));
    }
    let mut results = Vec::new();
    for check in checks {
        let (passed, output) = run_check(snapshot.path(), &check.command).await;
        results.push(CheckResult {
            name: check.name,
            passed,
            output,
        });
    }
    Ok(results)
}

async fn run_check(path: &Path, command: &[String]) -> (bool, String) {
    let result = timeout(Duration::from_secs(60), async {
        let mut process = Command::new(&command[0])
            .args(&command[1..])
            .current_dir(path)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        let stdout = process.stdout.take().expect("stdout is piped");
        let stderr = process.stderr.take().expect("stderr is piped");
        let (status, stdout, stderr) =
            tokio::try_join!(process.wait(), tail(stdout), tail(stderr))?;
        let log = [stdout.trim_end(), stderr.trim_end()]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        Ok::<_, std::io::Error>((
            status.success(),
            if log.is_empty() {
                status.to_string()
            } else {
                log
            },
        ))
    })
    .await;
    match result {
        Ok(Ok(result)) => result,
        Ok(Err(error)) => (false, error.to_string()),
        Err(_) => (false, "The command exceeded 60 seconds.".into()),
    }
}

async fn tail(mut pipe: impl AsyncRead + Unpin) -> std::io::Result<String> {
    const LIMIT: usize = 6_000;
    let mut output = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        let bytes = pipe.read(&mut chunk).await?;
        if bytes == 0 {
            return Ok(String::from_utf8_lossy(&output).into());
        }
        output.extend_from_slice(&chunk[..bytes]);
        if output.len() > LIMIT {
            output.drain(..output.len() - LIMIT);
        }
    }
}
