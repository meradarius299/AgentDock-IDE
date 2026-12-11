mod project;
mod providers;

use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Query, State},
    http::{header, HeaderMap, Method, Request, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use project::{Change, Changes, FileEdit, Project};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    env,
    path::PathBuf,
    sync::Arc,
};
use tokio::sync::{oneshot, Mutex};
use uuid::Uuid;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const REQUEST_LIMIT: usize = 1_000_000;

#[derive(Clone)]
struct App {
    origin: String,
    project: Arc<Project>,
    changes: Arc<Mutex<Changes>>,
    client: reqwest::Client,
    runs: Arc<Mutex<HashMap<String, Option<oneshot::Sender<()>>>>>,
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
    let path = env::args_os()
        .nth(1)
        .map_or_else(|| PathBuf::from("."), PathBuf::from);
    let project = Project::open(path).await?;
    let port = env::var("AGENTDOCK_PORT")
        .unwrap_or_else(|_| "4173".into())
        .parse::<u16>()?;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    let origin = format!("http://{}", listener.local_addr()?);
    println!("AgentDock IDE · {origin}\n{}", project.root.display());

    let state = App {
        origin,
        project: Arc::new(project),
        changes: Arc::new(Mutex::new(Changes::default())),
        runs: Arc::new(Mutex::new(HashMap::new())),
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

fn asset(kind: &'static str, html: &'static str) -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, format!("{kind}; charset=utf-8"))],
        html,
    )
}

fn header_text<'a>(headers: &'a HeaderMap, name: header::HeaderName) -> Option<&'a str> {
    headers.get(name)?.to_str().ok()
}

async fn local_only(State(app): State<App>, request: Request<Body>, next: Next) -> Response {
    let headers = request.headers();
    let origin = header_text(headers, header::ORIGIN);
    if header_text(headers, header::HOST) != app.origin.strip_prefix("http://")
        || origin.is_some_and(|origin| origin != app.origin)
        || (request.method() == Method::POST && origin != Some(app.origin.as_str()))
    {
        return Problem(StatusCode::FORBIDDEN, "Use the local AgentDock address.").into_response();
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
    Ok(Json(json!({
        "root": app.project.root,
        "version": VERSION,
        "files": app.project.tracked().await?,
        "branch": app.project.branch().await?,
    })))
}

async fn git_status(State(app): State<App>) -> Result<Json<Value>> {
    Ok(Json(json!({ "output": app.project.git_status().await? })))
}

#[derive(Deserialize)]
struct FileQuery {
    file: String,
}

async fn source(State(app): State<App>, Query(query): Query<FileQuery>) -> Result<Json<Value>> {
    let current = app.project.source(&query.file).await?;
    Ok(Json(json!({ "content": current.content })))
}

#[derive(Deserialize)]
struct ModelQuery {
    provider: providers::Provider,
}

async fn models(State(app): State<App>, Query(query): Query<ModelQuery>) -> Result<Json<Value>> {
    let models = query.provider.models(&app.client).await?;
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

async fn propose(State(app): State<App>, Json(input): Json<ProposalInput>) -> Result<Json<Value>> {
    let current = app.project.source(&input.file).await?;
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
            let (content, usage) = provider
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
    let diff = app.project.diff(&current.content, &next).await?;
    let (added, removed) = project::count_changes(&diff);
    let id = app.changes.lock().await.insert(vec![Change {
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
}

async fn agent_proposal(
    State(app): State<App>,
    Json(input): Json<AgentInput>,
) -> Result<Json<Value>> {
    let Some(run) = input.run.clone() else {
        return build_agent_proposal(&app, input).await;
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
            result = build_agent_proposal(&app, input) => result,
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

async fn build_agent_proposal(app: &App, input: AgentInput) -> Result<Json<Value>> {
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
        let _changes = app.changes.lock().await;
        let paths: Vec<_> = input.files.iter().map(String::as_str).collect();
        app.project.sources(&paths).await?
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
    let (edits, usage) = input
        .provider
        .revise_files(&app.client, &input.model, &input.task, &snapshots)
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
        let diff = app.project.diff(&before, &next).await?;
        let (added, removed) = project::count_changes(&diff);
        diffs.push(json!({ "file": file, "diff": diff, "added": added, "removed": removed }));
        changes.push(Change { file, before, next });
    }
    let id = if changes.is_empty() {
        None
    } else {
        Some(app.changes.lock().await.insert(changes)?.to_string())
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

async fn apply(State(app): State<App>, Json(input): Json<ApplyInput>) -> Result<Json<Value>> {
    let files = app
        .changes
        .lock()
        .await
        .apply(&app.project, input.proposal_id()?, true)
        .await?;
    Ok(Json(json!({ "content": files[0].content })))
}

async fn apply_agent(State(app): State<App>, Json(input): Json<ApplyInput>) -> Result<Json<Value>> {
    let files = app
        .changes
        .lock()
        .await
        .apply(&app.project, input.proposal_id()?, false)
        .await?;
    Ok(Json(json!({ "files": files })))
}

async fn discard_proposal(
    State(app): State<App>,
    Json(input): Json<ApplyInput>,
) -> Result<Json<Value>> {
    app.changes.lock().await.discard(input.proposal_id()?);
    Ok(Json(json!({})))
}
