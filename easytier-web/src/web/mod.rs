use axum::{
    Router,
    extract::State,
    http::{HeaderValue, StatusCode, Uri, header},
    middleware,
    response::{IntoResponse, Response},
    routing,
};
use axum_embed::ServeEmbed;
use rust_embed::RustEmbed;
use std::net::SocketAddr;
use tokio::net::TcpListener;
use tokio_util::task::AbortOnDropHandle;

/// Embed assets for web dashboard, build frontend first
#[derive(RustEmbed, Clone)]
#[folder = "frontend/dist/"]
struct Assets;

#[derive(Debug, serde::Deserialize, serde::Serialize)]
struct ApiMetaResponse {
    api_host: String,
}

async fn handle_api_meta(State(api_host): State<url::Url>) -> impl IntoResponse {
    api_meta_response(api_host.to_string())
}

// The frontend dist may bundle a static api_meta.js pointing at the official
// hosted console. Without --api-host this server is the API origin, so the
// bundled file must be overridden to keep the frontend on relative requests
// instead of sending credentials to a third-party domain.
async fn handle_same_origin_api_meta() -> impl IntoResponse {
    api_meta_response(String::new())
}

fn api_meta_response(api_host: String) -> Response<String> {
    Response::builder()
        .header(
            header::CONTENT_TYPE,
            "application/javascript; charset=utf-8",
        )
        .header(header::CACHE_CONTROL, "no-cache, no-store, must-revalidate")
        .header(header::PRAGMA, "no-cache")
        .header(header::EXPIRES, "0")
        .body(format!(
            "window.apiMeta = {}",
            serde_json::to_string(&ApiMetaResponse { api_host }).unwrap(),
        ))
        .unwrap()
}

// The hashed asset filenames change on every build, but browsers happily
// serve index.html from their heuristic cache and keep loading the old
// bundle. Serve the entry document explicitly with no-cache so upgrades are
// picked up on the next reload.
async fn handle_index() -> impl IntoResponse {
    let asset = Assets::get("index.html").expect("frontend dist must contain index.html");
    Response::builder()
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-cache, no-store, must-revalidate")
        .header(header::PRAGMA, "no-cache")
        .header(header::EXPIRES, "0")
        .body(String::from_utf8_lossy(&asset.data).to_string())
        .unwrap()
}

fn is_hashed_asset_path(path: &str) -> bool {
    if !path.starts_with("/assets/") || path.split('/').any(|part| part == "..") {
        return false;
    }
    let filename = path.rsplit('/').next().unwrap_or_default();
    let Some((stem, ext)) = filename.rsplit_once('.') else {
        return false;
    };
    // A dash can be part of the hash itself, not just the separator.
    !ext.is_empty()
        && stem.match_indices('-').any(|(i, _)| {
            let hash = &stem[i + 1..];
            i > 0
                && hash.len() >= 8
                && hash
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        })
}

// decision: set immutable Cache-Control for hashed /assets/ in easytier-web's static router; not in reverse-proxy config because web/mod.rs already owns SPA cache headers and handling it at the source covers all deployments and is unit-testable
async fn cache_hashed_assets(uri: Uri, mut response: Response) -> Response {
    if matches!(response.status(), StatusCode::OK | StatusCode::NOT_MODIFIED)
        && is_hashed_asset_path(uri.path())
    {
        response
            .headers_mut()
            .entry(header::CACHE_CONTROL)
            .or_insert(HeaderValue::from_static(
                "public, max-age=31536000, immutable",
            ));
    }
    response
}

pub fn build_router(api_host: Option<url::Url>) -> Router {
    let service = ServeEmbed::<Assets>::new();
    let router = Router::new();

    let router = if let Some(api_host) = api_host {
        let sub_router = Router::new()
            .route("/api_meta.js", routing::get(handle_api_meta))
            .with_state(api_host);
        router.merge(sub_router)
    } else {
        router.route("/api_meta.js", routing::get(handle_same_origin_api_meta))
    };

    let router = router
        .route("/", routing::get(handle_index))
        .route("/index.html", routing::get(handle_index));

    router
        .fallback_service(service)
        .layer(middleware::map_response(cache_hashed_assets))
}

pub struct WebServer {
    bind_addr: SocketAddr,
    router: Router,
    serve_task: Option<AbortOnDropHandle<()>>,
}

impl WebServer {
    pub async fn new(bind_addr: SocketAddr, router: Router) -> anyhow::Result<Self> {
        Ok(WebServer {
            bind_addr,
            router,
            serve_task: None,
        })
    }

    pub async fn start(self) -> Result<AbortOnDropHandle<()>, anyhow::Error> {
        let listener = TcpListener::bind(self.bind_addr).await?;
        let app = self.router;

        let task = AbortOnDropHandle::new(tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        }));

        Ok(task)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, http::Request};
    use tower::ServiceExt;

    #[test]
    fn only_hashed_asset_paths_match() {
        assert!(is_hashed_asset_path("/assets/fonts/name-A9_b-2cd.woff2"));
        assert!(is_hashed_asset_path("/assets/app-abcdef1234.wasm"));
        for path in [
            "/",
            "/index.html",
            "/api_meta.js",
            "/assets/plain.js",
            "/assets/../index.html",
            "/assets/../app-abcdefgh.js",
            "/app-abcdefgh.js",
            "/assets/app-abcdefg.js",
            "/assets/app-abcdef!h.js",
            "/assets/app-abcdefgh",
        ] {
            assert!(!is_hashed_asset_path(path), "path: {path}");
        }
    }

    #[tokio::test]
    async fn hashed_asset_is_immutable_on_load_and_revalidation() {
        let path = Assets::iter()
            .map(|file| format!("/{file}"))
            .find(|path| is_hashed_asset_path(path))
            .expect("frontend dist must contain a hashed asset");
        let router = build_router(None);
        let response = router
            .clone()
            .oneshot(Request::get(&path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let immutable = "public, max-age=31536000, immutable";
        assert_eq!(response.headers()[header::CACHE_CONTROL], immutable);

        let conditional = Request::get(&path)
            .header(header::IF_NONE_MATCH, &response.headers()[header::ETAG])
            .body(Body::empty())
            .unwrap();
        let response = router.oneshot(conditional).await.unwrap();
        assert_eq!(response.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(response.headers()[header::CACHE_CONTROL], immutable);
    }

    #[tokio::test]
    async fn missing_hashed_asset_is_not_immutable() {
        let response = build_router(None)
            .oneshot(
                Request::get("/assets/missing-abcdefgh.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert!(!response.headers().contains_key(header::CACHE_CONTROL));
    }

    async fn get_api_meta(router: Router) -> String {
        let response = router
            .oneshot(
                Request::get("/api_meta.js")
                    .body(axum::body::Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        String::from_utf8(body.to_vec()).unwrap()
    }

    #[tokio::test]
    async fn same_origin_mode_overrides_bundled_api_meta() {
        // Without --api-host the server itself is the API origin and must
        // neutralize the api_meta.js bundled with the frontend dist, which
        // points at the official hosted console.
        let body = get_api_meta(build_router(None)).await;
        assert_eq!(body, "window.apiMeta = {\"api_host\":\"\"}");
    }

    #[tokio::test]
    async fn index_html_is_served_with_no_cache() {
        for path in ["/", "/index.html"] {
            let response = build_router(None)
                .oneshot(Request::get(path).body(axum::body::Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(
                response
                    .headers()
                    .get(header::CACHE_CONTROL)
                    .unwrap()
                    .to_str()
                    .unwrap(),
                "no-cache, no-store, must-revalidate"
            );
            let body = axum::body::to_bytes(response.into_body(), usize::MAX)
                .await
                .unwrap();
            let body = String::from_utf8(body.to_vec()).unwrap();
            assert!(body.contains("<div id=\"app\">"), "path: {path}");
        }
    }

    #[tokio::test]
    async fn explicit_api_host_is_injected() {
        let body = get_api_meta(build_router(Some(
            "https://api.example.com".parse().unwrap(),
        )))
        .await;
        assert_eq!(
            body,
            "window.apiMeta = {\"api_host\":\"https://api.example.com/\"}"
        );
    }
}
