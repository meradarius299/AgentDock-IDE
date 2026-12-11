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
use project::{Changes, Project};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{env, path::PathBuf, sync::Arc};
use tokio::sync::Mutex;
use uuid::Uuid;

const VERSION: &str = env!("CARGO_PKG_VERSION");
const REQUEST_LIMIT: usize = 1_000_000;

#[derive(Clone)]
struct App {
    origin: String,
    project: Arc<Project>,
    changes: Arc<Mutex<Changes>>,
    client: reqwest::Client,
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
        .route("/api/models", get(models))
        .route("/api/propose", post(propose))
        .route("/api/apply", post(apply))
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
    })))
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
    let next = match input.replacement {
        Some(replacement) => replacement,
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
            provider
                .revise(&app.client, model, task, &input.file, &current.content)
                .await?
        }
    };
    project::validate_text(&next)?;
    if next == current.content {
        return Ok(Json(
            json!({ "id": null, "diff": "", "added": 0, "removed": 0 }),
        ));
    }
    let diff = app.project.diff(&current.content, &next).await?;
    let (added, removed) = project::count_changes(&diff);
    let id = app
        .changes
        .lock()
        .await
        .insert(input.file, current.content, next);
    Ok(Json(
        json!({ "id": id.to_string(), "diff": diff, "added": added, "removed": removed }),
    ))
}

#[derive(Deserialize)]
struct ApplyInput {
    id: String,
}

async fn apply(State(app): State<App>, Json(input): Json<ApplyInput>) -> Result<Json<Value>> {
    let id =
        Uuid::parse_str(&input.id).map_err(|_| Problem::missing("Generate a new proposal."))?;
    let content = app.changes.lock().await.apply(&app.project, id).await?;
    Ok(Json(json!({ "content": content })))
}
