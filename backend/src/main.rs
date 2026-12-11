mod project;
mod providers;
mod updates;
mod verification;

use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Query, State},
    http::{header, HeaderMap, Method, Request, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Extension, Json, Router,
};
use project::{Change, Changes, FileEdit, Project};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    env,
    path::PathBuf,
    process::{Command, Stdio},
    sync::Arc,
};
use tokio::sync::{oneshot, Mutex, RwLock};
use uuid::Uuid;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const REQUEST_LIMIT: usize = 1_000_000;

#[derive(Clone)]
struct App {
    origin: String,
    workspace: Arc<RwLock<Option<Workspace>>>,
    keys: Arc<Mutex<HashMap<providers::Provider, String>>>,
    client: reqwest::Client,
    runs: Arc<Mutex<HashMap<String, Option<oneshot::Sender<()>>>>>,
    updater: updates::Updater,
}

#[derive(Clone)]
struct Workspace {
    id: Uuid,
    project: Arc<Project>,
    changes: Arc<Mutex<Changes>>,
}

impl Workspace {
    async fn open(path: PathBuf) -> std::io::Result<Self> {
        Ok(Self {
            id: Uuid::new_v4(),
            project: Arc::new(Project::open(path).await?),
            changes: Arc::new(Mutex::new(Changes::default())),
        })
    }

    async fn info(&self) -> Result<Value> {
        Ok(json!({
            "id": self.id.to_string(),
            "root": self.project.root,
            "version": VERSION,
            "files": self.project.tracked().await?,
            "branch": self.project.branch().await?,
        }))
    }
}

impl App {
    async fn connection(&self, provider: providers::Provider) -> Result<providers::Connection> {
        let key = self.keys.lock().await.get(&provider).cloned();
        providers::Connection::new(provider, key)
    }
}

#[derive(Debug)]
struct Problem(StatusCode, &'static str);

type Result<T> = std::result::Result<T, Problem>;

impl Problem {
    fn internal(error: impl std::fmt::Display) -> Self {
        eprintln!("{error}");
        Self(
            StatusCode::INTERNAL_SERVER_ERROR,
            "AgentDock could not complete the operation.",
        )
    }

    fn bad(message: &'static str) -> Self {
        Self(StatusCode::BAD_REQUEST, message)
    }

    fn missing(message: &'static str) -> Self {
        Self(StatusCode::NOT_FOUND, message)
    }
}

impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

#[tokio::main]
async fn main() -> std::result::Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args_os().skip(1);
    let first = args.next();
    let launch = first.as_deref().is_some_and(|arg| arg == "--open");
    let project = if launch { args.next() } else { first };
    if project.as_deref().is_some_and(|arg| arg == "--version") {
        println!("AgentDock IDE {VERSION}");
        return Ok(());
    }
    if project
        .as_deref()
        .is_some_and(|arg| arg == "--verify-update-asset")
    {
        let path = args
            .next()
            .ok_or("Pass the asset path. Its .sig file must be next to it.")?;
        updates::verify_file(PathBuf::from(path).as_path()).map_err(std::io::Error::other)?;
        println!("Verified AgentDock release signature.");
        return Ok(());
    }
    let workspace = match project {
        Some(path) => Some(Workspace::open(PathBuf::from(path)).await?),
        None => None,
    };
    let port = env::var("AGENTDOCK_PORT")
        .unwrap_or_else(|_| "4173".into())
        .parse::<u16>()?;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    let origin = format!("http://{}", listener.local_addr()?);
    println!("AgentDock IDE · {origin}");
    if launch {
        let url = origin.clone();
        tokio::task::spawn_blocking(move || open_browser(&url));
    }

    let state = App {
        origin,
        workspace: Arc::new(RwLock::new(workspace)),
        keys: Arc::new(Mutex::new(HashMap::new())),
        runs: Arc::new(Mutex::new(HashMap::new())),
        updater: updates::Updater::new()?,
        client: reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
    };
    let app = Router::new()
        .route(
            "/",
            get(|| async { asset("text/html", include_str!("../../public/index.html")) }),
        )
        .route(
            "/app.js",
            get(|| async { asset("text/javascript", include_str!("../../public/app.js")) }),
        )
        .route(
            "/style.css",
            get(|| async { asset("text/css", include_str!("../../public/style.css")) }),
        )
        .route("/api/project", get(info))
        .route("/api/open-project", post(open_project))
        .route("/api/provider-keys", get(key_status).post(set_key))
        .route("/api/updates", get(updates::check))
        .route("/api/download-update", post(updates::download))
        .route("/api/verify-proposal", post(verify_proposal))
        .route("/api/source", get(source))
        .route("/api/git-status", get(git_status))
        .route("/api/models", get(models))
        .route("/api/propose", post(propose))
        .route("/api/apply", post(apply))
        .route("/api/agent-proposal", post(agent_proposal))
        .route("/api/cancel-run", post(cancel_run))
        .route("/api/apply-agent", post(apply_agent))
        .route("/api/discard-proposal", post(discard_proposal))
        .fallback(|| async { Problem::missing("Page not found.") })
        .layer(DefaultBodyLimit::max(REQUEST_LIMIT))
        .layer(middleware::from_fn_with_state(state.clone(), local_only))
        .with_state(state);
    axum::serve(listener, app).await?;
    Ok(())
}

fn open_browser(url: &str) {
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut browser = Command::new("rundll32.exe");
        browser.arg("url.dll,FileProtocolHandler");
        browser
    };
    #[cfg(target_os = "macos")]
    let mut command = Command::new("open");
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let mut command = Command::new("xdg-open");

    let result = command
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    if !matches!(result, Ok(status) if status.success()) {
        eprintln!("Open {url} in your browser.");
    }
}

fn asset(kind: &'static str, html: &'static str) -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, format!("{kind}; charset=utf-8"))],
        html,
    )
}

fn header_text<'a>(headers: &'a HeaderMap, name: header::HeaderName) -> Option<&'a str> {
    headers.get(name)?.to_str().ok()
}

async fn local_only(State(app): State<App>, mut request: Request<Body>, next: Next) -> Response {
    let headers = request.headers();
    let origin = header_text(headers, header::ORIGIN);
    if header_text(headers, header::HOST) != app.origin.strip_prefix("http://")
        || origin.is_some_and(|origin| origin != app.origin)
        || (request.method() == Method::POST && origin != Some(app.origin.as_str()))
    {
        return Problem(StatusCode::FORBIDDEN, "Use the local AgentDock address.").into_response();
    }
    if matches!(
        request.uri().path(),
        "/api/source"
            | "/api/git-status"
            | "/api/propose"
            | "/api/agent-proposal"
            | "/api/apply"
            | "/api/apply-agent"
            | "/api/discard-proposal"
            | "/api/verify-proposal"
    ) {
        let Some(workspace) = app.workspace.read().await.clone() else {
            return Problem::bad("Open a Git project first.").into_response();
        };
        let project_header = header::HeaderName::from_static("x-agentdock-project");
        if header_text(request.headers(), project_header)
            .is_some_and(|id| Uuid::parse_str(id).ok() != Some(workspace.id))
        {
            return Problem(
                StatusCode::CONFLICT,
                "The active project changed. Reload this tab.",
            )
            .into_response();
        }
        request.extensions_mut().insert(workspace);
    }
    let mut response = next.run(request).await;
    for (name, value) in [
        (header::CACHE_CONTROL, "no-store"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (
            header::CONTENT_SECURITY_POLICY,
            "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
        ),
    ] {
        response
            .headers_mut()
            .insert(name, header::HeaderValue::from_static(value));
    }
    response
}

async fn info(State(app): State<App>) -> Result<Json<Value>> {
    let workspace = app.workspace.read().await.clone();
    match workspace {
        Some(workspace) => Ok(Json(workspace.info().await?)),
        None => Ok(Json(
            json!({ "root": null, "version": VERSION, "files": [], "branch": null }),
        )),
    }
}

#[derive(Deserialize)]
struct OpenProject {
    path: String,
}

async fn open_project(
    State(app): State<App>,
    Json(input): Json<OpenProject>,
) -> Result<Json<Value>> {
    if input.path.trim().is_empty() {
        return Err(Problem::bad(
            "Enter a folder inside a local Git repository.",
        ));
    }
    let workspace = Workspace::open(PathBuf::from(input.path.trim()))
        .await
        .map_err(|_| {
            Problem::bad("That folder is unavailable or is not inside a Git repository.")
        })?;
    let info = workspace.info().await?;
    let mut current = app.workspace.write().await;
    if let Some(old) = current
        .as_ref()
        .filter(|old| old.project.root == workspace.project.root)
    {
        let mut info = info;
        info["id"] = json!(old.id.to_string());
        return Ok(Json(info));
    }
    *current = Some(workspace);
    Ok(Json(info))
}

async fn git_status(Extension(workspace): Extension<Workspace>) -> Result<Json<Value>> {
    Ok(Json(
        json!({ "output": workspace.project.git_status().await? }),
    ))
}

async fn key_status(State(app): State<App>) -> Json<Value> {
    let keys: Vec<_> = app.keys.lock().await.keys().copied().collect();
    Json(json!({ "configured": keys }))
}

#[derive(Deserialize)]
struct KeyInput {
    provider: providers::Provider,
    key: Option<String>,
}

async fn set_key(State(app): State<App>, Json(input): Json<KeyInput>) -> Result<Json<Value>> {
    if !input.provider.cloud() {
        return Err(Problem::bad("That provider does not use a cloud API key."));
    }
    let key = input.key.as_deref().map(str::trim);
    if key.is_some_and(|key| {
        key.is_empty()
            || key.len() > 4096
            || key.chars().any(|ch| ch.is_whitespace() || ch.is_control())
    }) {
        return Err(Problem::bad("Enter a valid API key."));
    }
    let mut keys = app.keys.lock().await;
    if let Some(key) = key {
        keys.insert(input.provider, key.to_owned());
    } else {
        keys.remove(&input.provider);
    }
    Ok(Json(
        json!({ "configured": keys.keys().copied().collect::<Vec<_>>() }),
    ))
}

#[derive(Deserialize)]
struct VerifyInput {
    id: String,
    checks: Vec<verification::Check>,
}

async fn verify_proposal(
    Extension(workspace): Extension<Workspace>,
    Json(input): Json<VerifyInput>,
) -> Result<Json<Value>> {
    let id =
        Uuid::parse_str(&input.id).map_err(|_| Problem::missing("Generate a proposal first."))?;
    let snapshot = {
        let changes = workspace.changes.lock().await;
        let edits = changes.verification_edits(&workspace.project, id).await?;
        verification::snapshot(&workspace.project, &edits).await?
    };
    Ok(Json(
        json!({ "checks": verification::run(snapshot, input.checks).await? }),
    ))
}

#[derive(Deserialize)]
struct FileQuery {
    file: String,
}

async fn source(
    Extension(workspace): Extension<Workspace>,
    Query(query): Query<FileQuery>,
) -> Result<Json<Value>> {
    let current = workspace.project.source(&query.file).await?;
    Ok(Json(json!({ "content": current.content })))
}

#[derive(Deserialize)]
struct ModelQuery {
    provider: providers::Provider,
}

async fn models(State(app): State<App>, Query(query): Query<ModelQuery>) -> Result<Json<Value>> {
    let models = app
        .connection(query.provider)
        .await?
        .models(&app.client)
        .await?;
    Ok(Json(json!({ "models": models })))
}

#[derive(Deserialize)]
struct ProposalInput {
    file: String,
    replacement: Option<String>,
    provider: Option<providers::Provider>,
    model: Option<String>,
    task: Option<String>,
}

async fn propose(
    State(app): State<App>,
    Extension(workspace): Extension<Workspace>,
    Json(input): Json<ProposalInput>,
) -> Result<Json<Value>> {
    let current = workspace.project.source(&input.file).await?;
    let (next, usage) = match input.replacement {
        Some(replacement) => (replacement, None),
        None => {
            let provider = input
                .provider
                .ok_or_else(|| Problem::bad("Choose a supported provider."))?;
            let model = input
                .model
                .as_deref()
                .filter(|model| !model.trim().is_empty())
                .ok_or_else(|| Problem::bad("Choose a model."))?;
            let task = input
                .task
                .as_deref()
                .filter(|task| !task.trim().is_empty() && task.len() <= 12_000)
                .ok_or_else(|| Problem::bad("Enter a task under 12 KB."))?;
            let (content, usage) = app
                .connection(provider)
                .await?
                .revise(&app.client, model, task, &input.file, &current.content)
                .await?;
            (content, Some(usage))
        }
    };
    project::validate_text(&next)?;
    if next == current.content {
        return Ok(Json(
            json!({ "id": null, "diff": "", "added": 0, "removed": 0, "usage": usage }),
        ));
    }
    let diff = workspace.project.diff(&current.content, &next).await?;
    let (added, removed) = project::count_changes(&diff);
    let id = workspace.changes.lock().await.insert(vec![Change {
        file: input.file,
        before: current.content,
        next,
    }])?;
    Ok(Json(
        json!({ "id": id.to_string(), "diff": diff, "added": added, "removed": removed, "usage": usage }),
    ))
}

#[derive(Deserialize)]
struct AgentInput {
    run: Option<String>,
    files: Vec<String>,
    provider: providers::Provider,
    model: String,
    task: String,
    #[serde(default)]
    instructions: String,
}

async fn agent_proposal(
    State(app): State<App>,
    Extension(workspace): Extension<Workspace>,
    Json(input): Json<AgentInput>,
) -> Result<Json<Value>> {
    let Some(run) = input.run.clone() else {
        return build_agent_proposal(&app, workspace, input).await;
    };
    if run.is_empty() || run.len() > 80 {
        return Err(Problem::bad("Invalid agent run."));
    }
    let (sender, receiver) = oneshot::channel();
    {
        let mut runs = app.runs.lock().await;
        if runs.contains_key(&run) {
            return Err(Problem(
                StatusCode::CONFLICT,
                "That agent run is already active.",
            ));
        }
        runs.insert(run.clone(), Some(sender));
    }
    let job = tokio::spawn(async move {
        let result = tokio::select! {
            biased;
            _ = receiver => Ok(Json(json!({ "id": null, "files": [], "cancelled": true }))),
            result = build_agent_proposal(&app, workspace, input) => result,
        };
        app.runs.lock().await.remove(&run);
        result
    });
    job.await.map_err(Problem::internal)?
}

#[derive(Deserialize)]
struct CancelInput {
    run: String,
}

async fn cancel_run(State(app): State<App>, Json(input): Json<CancelInput>) -> Result<Json<Value>> {
    let stopped = app
        .runs
        .lock()
        .await
        .get_mut(&input.run)
        .and_then(Option::take)
        .is_some_and(|sender| sender.send(()).is_ok());
    Ok(Json(json!({ "stopped": stopped })))
}

async fn build_agent_proposal(
    app: &App,
    workspace: Workspace,
    input: AgentInput,
) -> Result<Json<Value>> {
    if input.files.is_empty()
        || input.files.len() > 12
        || input.files.iter().collect::<HashSet<_>>().len() != input.files.len()
    {
        return Err(Problem::bad("Select between 1 and 12 distinct files."));
    }
    if input.model.trim().is_empty() || input.task.trim().is_empty() || input.task.len() > 12_000 {
        return Err(Problem::bad("Choose a model and enter a task under 12 KB."));
    }

    let current = {
        let _changes = workspace.changes.lock().await;
        let paths: Vec<_> = input.files.iter().map(String::as_str).collect();
        workspace.project.sources(&paths).await?
    };
    if current
        .iter()
        .map(|source| source.content.len())
        .sum::<usize>()
        > 160_000
    {
        return Err(Problem::bad("Select files under 160 KB in total."));
    }
    let snapshots: Vec<_> = input
        .files
        .into_iter()
        .zip(current)
        .map(|(file, source)| FileEdit {
            file,
            content: source.content,
        })
        .collect();
    if input.instructions.len() > 8_000 {
        return Err(Problem::bad("Keep agent instructions under 8 KB."));
    }
    let task = if input.instructions.trim().is_empty() {
        input.task
    } else {
        format!(
            "Task instructions:\n{}\n\nTask:\n{}",
            input.instructions, input.task
        )
    };
    let (edits, usage) = app
        .connection(input.provider)
        .await?
        .revise_files(&app.client, &input.model, &task, &snapshots)
        .await?;
    if edits.iter().map(|edit| edit.content.len()).sum::<usize>() > 160_000 {
        return Err(Problem(
            StatusCode::BAD_GATEWAY,
            "The model returned more than 160 KB of edits.",
        ));
    }
    let count = edits.len();
    let mut edits: HashMap<_, _> = edits
        .into_iter()
        .map(|edit| (edit.file, edit.content))
        .collect();
    if edits.len() != count
        || edits
            .keys()
            .any(|file| !snapshots.iter().any(|snapshot| &snapshot.file == file))
    {
        return Err(Problem(
            StatusCode::BAD_GATEWAY,
            "The model returned duplicate edits or files outside its scope.",
        ));
    }

    let mut changes = Vec::new();
    let mut diffs = Vec::new();
    for FileEdit {
        file,
        content: before,
    } in snapshots
    {
        let Some(next) = edits.remove(&file) else {
            continue;
        };
        project::validate_text(&next)?;
        if next == before {
            continue;
        }
        let diff = workspace.project.diff(&before, &next).await?;
        let (added, removed) = project::count_changes(&diff);
        diffs.push(json!({ "file": file, "diff": diff, "added": added, "removed": removed }));
        changes.push(Change { file, before, next });
    }
    let id = if changes.is_empty() {
        None
    } else {
        Some(workspace.changes.lock().await.insert(changes)?.to_string())
    };
    Ok(Json(json!({ "id": id, "files": diffs, "usage": usage })))
}

#[derive(Deserialize)]
struct ApplyInput {
    id: String,
}

impl ApplyInput {
    fn proposal_id(&self) -> Result<Uuid> {
        Uuid::parse_str(&self.id).map_err(|_| Problem::missing("Generate a new proposal."))
    }
}

async fn apply(
    Extension(workspace): Extension<Workspace>,
    Json(input): Json<ApplyInput>,
) -> Result<Json<Value>> {
    let files = workspace
        .changes
        .lock()
        .await
        .apply(&workspace.project, input.proposal_id()?, true)
        .await?;
    Ok(Json(json!({ "content": files[0].content })))
}

async fn apply_agent(
    Extension(workspace): Extension<Workspace>,
    Json(input): Json<ApplyInput>,
) -> Result<Json<Value>> {
    let files = workspace
        .changes
        .lock()
        .await
        .apply(&workspace.project, input.proposal_id()?, false)
        .await?;
    Ok(Json(json!({ "files": files })))
}

async fn discard_proposal(
    Extension(workspace): Extension<Workspace>,
    Json(input): Json<ApplyInput>,
) -> Result<Json<Value>> {
    workspace.changes.lock().await.discard(input.proposal_id()?);
    Ok(Json(json!({})))
}
