//! Short-lived, limited-use transfer tickets. Only the capability endpoint
//! returns the payload. A GET counts as a use, including browser prefetches.
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard},
};

use axum::{
    Extension, Json, Router,
    extract::Path,
    http::{Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{delete, get},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Duration, Utc};
use rand::{RngCore, rngs::OsRng};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{
    AppStateInner, HttpHandleError, NetworkConfig, NetworkConfigExt, TomlConfigLoader, UserIdInDb,
    authed_user_id, other_error, users::AuthSession,
};

const CAPACITY: usize = 256;

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Config,
    Enroll,
}

#[derive(Deserialize)]
struct CreateShare {
    kind: Kind,
    name: Option<String>,
    toml_config: Option<String>,
    config_server_url: Option<String>,
    secure_mode: Option<bool>,
    ttl_seconds: Option<u64>,
    max_uses: Option<u32>,
}

#[derive(Clone, Serialize)]
struct Metadata {
    code: String,
    kind: Kind,
    name: Option<String>,
    expires_at: DateTime<Utc>,
    max_uses: u32,
    remaining_uses: u32,
}

#[derive(Clone, Default, Serialize)]
struct Payload {
    toml_config: Option<String>,
    config: Option<Box<NetworkConfig>>,
    config_server_url: Option<String>,
    secure_mode: Option<bool>,
}

impl CreateShare {
    fn payload(&mut self) -> Result<Payload, HttpHandleError> {
        let invalid = |message: &str| (StatusCode::BAD_REQUEST, Json(other_error(message)));
        if self.name.as_ref().is_some_and(|s| s.chars().count() > 128) {
            return Err(invalid("name must be at most 128 characters"));
        }
        match self.kind {
            Kind::Config => {
                let text = self
                    .toml_config
                    .take()
                    .filter(|s| !s.trim().is_empty() && s.len() <= 64 * 1024)
                    .ok_or_else(|| invalid("toml_config is required and must not exceed 64 KiB"))?;
                let config = TomlConfigLoader::new_from_str(&text)
                    .and_then(|loader| NetworkConfig::new_from_config(&loader))
                    .map_err(|_| invalid("invalid TOML network configuration"))?;
                Ok(Payload {
                    toml_config: Some(text),
                    config: Some(Box::new(config)),
                    ..Default::default()
                })
            }
            Kind::Enroll => {
                let address = self.config_server_url.as_deref().unwrap_or_default().trim();
                if address.len() > 4096 || !url::Url::parse(address).is_ok_and(|url| url.has_host())
                {
                    return Err(invalid("invalid config_server_url"));
                }
                Ok(Payload {
                    config_server_url: Some(address.to_owned()),
                    secure_mode: Some(self.secure_mode.unwrap_or(true)),
                    ..Default::default()
                })
            }
        }
    }
}

struct Ticket {
    owner: UserIdInDb,
    metadata: Metadata,
    payload: Arc<Payload>,
}

// decision: store ephemeral QR share tokens in a bounded in-memory TTL store; not add a SeaORM SQLite migration because share codes are short-lived transfer tickets and avoiding schema migrations prevents conflicts when selectively syncing upstream EasyTier; revisit when long-lived share links surviving server restarts are required.
#[derive(Clone, Default)]
pub(super) struct ShareStore(Arc<Mutex<HashMap<String, Ticket>>>);

impl ShareStore {
    fn active(&self) -> MutexGuard<'_, HashMap<String, Ticket>> {
        let mut entries = self.0.lock().expect("share store poisoned");
        let now = Utc::now();
        entries.retain(|_, ticket| ticket.metadata.expires_at > now);
        entries
    }

    fn create(
        &self,
        owner: UserIdInDb,
        mut request: CreateShare,
    ) -> Result<Metadata, HttpHandleError> {
        let payload = Arc::new(request.payload()?);
        let max_uses = request.max_uses.unwrap_or(5).clamp(1, 100);
        let ttl = Duration::seconds(request.ttl_seconds.unwrap_or(600).clamp(60, 86400) as i64);
        let mut entries = self.active();
        if entries.len() >= CAPACITY {
            return Err((
                StatusCode::SERVICE_UNAVAILABLE,
                Json(other_error("share capacity reached")),
            ));
        }
        let code = loop {
            let mut bytes = [0; 16];
            OsRng.fill_bytes(&mut bytes);
            let code = URL_SAFE_NO_PAD.encode(bytes);
            if !entries.contains_key(&code) {
                break code;
            }
        };
        let metadata = Metadata {
            code: code.clone(),
            kind: request.kind,
            name: request.name,
            expires_at: Utc::now() + ttl,
            max_uses,
            remaining_uses: max_uses,
        };
        entries.insert(
            code,
            Ticket {
                owner,
                metadata: metadata.clone(),
                payload,
            },
        );
        Ok(metadata)
    }

    fn read(&self, code: &str, consume: bool) -> Option<(Metadata, Arc<Payload>)> {
        let mut entries = self.active();
        let ticket = entries.get_mut(code)?;
        if consume {
            ticket.metadata.remaining_uses -= 1;
        }
        let result = (ticket.metadata.clone(), ticket.payload.clone());
        if ticket.metadata.remaining_uses == 0 {
            entries.remove(code);
        }
        Some(result)
    }
}

pub(super) fn router() -> Router<AppStateInner> {
    Router::new()
        .route("/api/v1/shares", get(list).post(create))
        .route("/api/v1/shares/{code}", delete(revoke))
}

async fn create(
    auth: AuthSession,
    Extension(store): Extension<ShareStore>,
    Json(request): Json<CreateShare>,
) -> Result<impl IntoResponse, HttpHandleError> {
    let metadata = store.create(authed_user_id(&auth).await?, request)?;
    Ok((
        StatusCode::CREATED,
        [(header::CACHE_CONTROL, "no-store")],
        Json(metadata),
    ))
}

async fn list(
    auth: AuthSession,
    Extension(store): Extension<ShareStore>,
) -> Result<impl IntoResponse, HttpHandleError> {
    let owner = authed_user_id(&auth).await?;
    let shares: Vec<_> = store
        .active()
        .values()
        .filter(|ticket| ticket.owner == owner)
        .map(|ticket| ticket.metadata.clone())
        .collect();
    Ok((
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({"shares": shares})),
    ))
}

async fn revoke(
    auth: AuthSession,
    Extension(store): Extension<ShareStore>,
    Path(code): Path<String>,
) -> Result<StatusCode, HttpHandleError> {
    let owner = authed_user_id(&auth).await?;
    let mut entries = store.active();
    if !entries
        .get(&code)
        .is_some_and(|ticket| ticket.owner == owner)
    {
        return Ok(StatusCode::NOT_FOUND);
    }
    entries.remove(&code);
    Ok(StatusCode::NO_CONTENT)
}

pub(super) async fn redeem(
    method: Method,
    Extension(store): Extension<ShareStore>,
    Path(code): Path<String>,
) -> Response {
    let headers = [(header::CACHE_CONTROL, "no-store")];
    // Axum also routes HEAD to GET. Metadata probes must not consume a use.
    let Some((metadata, payload)) = store.read(&code, method == Method::GET) else {
        return (StatusCode::NOT_FOUND, headers).into_response();
    };
    let mut result = json!(&*payload);
    result["kind"] = json!(metadata.kind);
    result["name"] = json!(metadata.name);
    result["expires_at"] = json!(metadata.expires_at);
    result["remaining_uses"] = json!(metadata.remaining_uses);
    (headers, Json(result)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_store_prunes_expired_tickets_without_evicting_active_ones() {
        let store = ShareStore::default();
        let create = || {
            store.create(1, serde_json::from_value(json!({"kind":"enroll", "config_server_url":"ws://localhost:22020", "max_uses":500})).unwrap())
        };
        let first = create().unwrap();
        assert_eq!(first.remaining_uses, 100);
        for _ in 1..CAPACITY {
            create().unwrap();
        }
        assert!(create().is_err());
        store
            .active()
            .get_mut(&first.code)
            .unwrap()
            .metadata
            .expires_at = Utc::now();
        let next = create().unwrap();
        assert!(store.read(&first.code, true).is_none());
        assert_eq!(
            store.read(&next.code, true).unwrap().1.secure_mode,
            Some(true)
        );
    }
}
