use std::time::Duration;

use axum::body::{Body, BodyDataStream, to_bytes};
use futures::StreamExt;
use serde_json::{Value, json};
use tokio::time::timeout;
use tower::ServiceExt;
use uuid::Uuid;

use super::*;
use crate::{client_manager::HeartbeatPolicy, db::DeviceHeartbeatRecord, webhook::WebhookConfig};

struct Server {
    db: Db,
    router: Router,
}

impl Server {
    async fn new(downloads: &str, oidc_enabled: bool, disable_registration: bool) -> Self {
        let db = Db::memory_db().await;
        let flags = Arc::new(FeatureFlags {
            disable_registration,
            ..Default::default()
        });
        let webhook = Arc::new(WebhookConfig::new(None, None, None, None, None));
        let mut manager = ClientManager::new(
            db.clone(),
            None,
            HeartbeatPolicy::default(),
            flags.clone(),
            webhook.clone(),
        );
        let listener =
            crate::get_config_server_listeners("udp", 0, Some("127.0.0.1".parse().unwrap()))
                .unwrap()
                .pop()
                .unwrap();
        manager.add_listener(listener).await.unwrap();
        let manager = Arc::new(manager);
        let service = Arc::new(CentralNetworkService::new(db.clone(), manager.clone()));
        let mut oidc = oidc::OidcConfig::disabled();
        oidc.enabled = oidc_enabled;
        let server = RestfulServer::new(
            "127.0.0.1:0".parse().unwrap(),
            manager,
            service,
            db.clone(),
            None,
            flags,
            oidc,
            webhook,
            "udp".into(),
            22020,
            None,
            downloads.into(),
        )
        .await
        .unwrap();
        let store = SqliteStore::new(db.inner());
        store.migrate().await.unwrap();
        Self {
            db,
            router: server.router(store),
        }
    }

    async fn request(&self, method: &str, path: &str, cookie: &str, body: Value) -> Response {
        let mut req = Request::builder()
            .method(method)
            .uri(format!("/api/v1/{path}"));
        if !cookie.is_empty() {
            req = req.header(header::COOKIE, cookie);
        }
        if path.contains("events") {
            req = req.header(header::ACCEPT_ENCODING, "gzip, br");
        }
        let req = req
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        self.router.clone().oneshot(req).await.unwrap()
    }

    async fn login(&self, username: &str) -> (UserIdInDb, String) {
        let user = self
            .db
            .create_user_and_join_users_group(username, password_auth::generate_hash("example"))
            .await
            .unwrap();
        (user.id, self.sign_in(username).await)
    }

    async fn sign_in(&self, username: &str) -> String {
        let response = self
            .request(
                "POST",
                "auth/login",
                "",
                json!({"username":username,"password":"example"}),
            )
            .await;
        assert_eq!(response.status(), StatusCode::OK);
        let cookie = response.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap();
        cookie.to_owned()
    }

    async fn stream(&self, path: &str, cookie: &str) -> BodyDataStream {
        assert_eq!(
            self.request("GET", path, "", Value::Null).await.status(),
            StatusCode::UNAUTHORIZED
        );
        let response = self.request("GET", path, cookie, Value::Null).await;
        assert_eq!(response.status(), StatusCode::OK);
        let headers = response.headers();
        assert_eq!(headers[header::CONTENT_TYPE], "text/event-stream");
        assert_eq!(headers["x-accel-buffering"], "no");
        assert_eq!(headers[header::CACHE_CONTROL], "no-cache, no-transform");
        assert!(!headers.contains_key(header::CONTENT_ENCODING));
        response.into_body().into_data_stream()
    }
}

async fn body(response: Response) -> Value {
    assert!(response.status().is_success(), "{:?}", response.status());
    serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap()).unwrap()
}

async fn next_event(stream: &mut BodyDataStream, expected: &str) -> Value {
    let frame = timeout(Duration::from_secs(4), stream.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let mut lines = std::str::from_utf8(&frame).unwrap().lines();
    assert_eq!(lines.next().unwrap(), format!("event: {expected}"));
    serde_json::from_str(lines.next().unwrap().strip_prefix("data: ").unwrap()).unwrap()
}

#[tokio::test]
async fn public_info_exposes_server_options_without_login() {
    for (url, expected, enabled) in [
        ("  ", "/releases", false),
        (" /downloads ", "/downloads", true),
    ] {
        let server = Server::new(url, enabled, enabled).await;
        let info = body(server.request("GET", "public-info", "", Value::Null).await).await;
        assert_eq!(
            info,
            json!({"version":crate::EASYTIER_VERSION,"registration_enabled": !enabled,"oidc_enabled": enabled,"downloads_base_url": expected})
        );
    }
}

#[tokio::test]
async fn workspace_stream_sends_only_changed_topics_for_authenticated_user() {
    let server = Server::new("", false, false).await;
    let (user_id, cookie) = server.login("workspace-user").await;
    let mut stream = server.stream("events", &cookie).await;
    assert_eq!(
        next_event(&mut stream, "snapshot").await,
        json!({"summary":{"device_count":0},"machines":[],"networks":[],"blocked":[]})
    );
    let db = &server.db;
    db.upsert_device_heartbeat(DeviceHeartbeatRecord {
        user_id,
        machine_id: Uuid::new_v4(),
        hostname: "device".into(),
        easytier_version: "1".into(),
        device_os: "{}".into(),
        client_url: String::new(),
    })
    .await
    .unwrap();
    db.events.notify_devices(user_id + 1);
    assert!(
        timeout(Duration::from_millis(350), stream.next())
            .await
            .is_err()
    );
    for _ in 0..8 {
        db.events.notify_devices(user_id);
    }
    let machines = next_event(&mut stream, "machines").await;
    assert_eq!(machines["summary"]["device_count"], 1);
    assert_eq!(machines["machines"][0]["info"]["hostname"], "device");
    let request = json!({"settings":{"display_name":"Test","network_name":"test","networking_method":"Standalone","virtual_cidr":"10.88.0.0/24"}});
    let created = body(server.request("POST", "networks", &cookie, request).await).await;
    let networks = next_event(&mut stream, "networks").await;
    assert_eq!(networks["networks"][0]["network_id"], created["network_id"]);
    // An ordinary devices refresh also reconciles network summaries, but
    // does not invalidate network details when the summary is unchanged.
    db.events.notify_devices(user_id);
    assert!(
        timeout(Duration::from_millis(350), stream.next())
            .await
            .is_err()
    );
    drop(stream);
    assert!(!db.events.has_subscribers());
}

async fn assert_closed(stream: &mut BodyDataStream) {
    assert!(
        timeout(Duration::from_secs(2), stream.next())
            .await
            .expect("stream did not close")
            .is_none()
    );
}

#[tokio::test]
async fn logout_closes_only_the_revoked_session_and_password_change_revokes_other_sessions() {
    let server = Server::new("", false, false).await;
    let (_, cookie) = server.login("stream-owner").await;
    let second = server.sign_in("stream-owner").await;
    let mut workspace = server.stream("events", &cookie).await;
    let mut machine = server
        .stream(
            &format!("machines/{}/events?interval_ms=10000", Uuid::new_v4()),
            &second,
        )
        .await;
    next_event(&mut workspace, "snapshot").await;
    next_event(&mut machine, "instances").await;
    assert_eq!(
        server
            .request("GET", "auth/logout", &cookie, Value::Null)
            .await
            .status(),
        StatusCode::OK
    );
    assert_closed(&mut workspace).await;
    // The second session still owns its queued frame after the first logout.
    next_event(&mut machine, "stream_error").await;
    let third = server.sign_in("stream-owner").await;
    assert_eq!(
        server
            .request(
                "PUT",
                "auth/password",
                &third,
                json!({"new_password":"replacement"})
            )
            .await
            .status(),
        StatusCode::OK
    );
    assert_closed(&mut machine).await;
    drop((workspace, machine));
    assert!(!server.db.events.has_subscribers());
}

#[tokio::test]
async fn credential_mutation_invalidates_network_details_without_summary_changes() {
    let server = Server::new("", false, false).await;
    let (_, cookie) = server.login("network-owner").await;
    let request = json!({"settings":{"display_name":"Secure","network_name":"secure","networking_method":"Standalone","secure_mode":true}});
    let created = body(server.request("POST", "networks", &cookie, request).await).await;
    let mut stream = server.stream("events", &cookie).await;
    let snapshot = next_event(&mut stream, "snapshot").await;
    let path = format!(
        "networks/{}/credentials",
        created["network_id"].as_str().unwrap()
    );
    let result = server
        .request("POST", &path, &cookie, json!({"ttl_seconds":600}))
        .await;
    assert_eq!(result.status(), StatusCode::OK);
    assert_eq!(
        next_event(&mut stream, "networks").await["networks"],
        snapshot["networks"]
    );
}

#[tokio::test]
async fn identical_machine_data_is_replayed_after_transient_rpc_error() {
    use axum::response::{IntoResponse, Sse};
    use easytier_core::management::remote_client::RemoteClientError;
    let mut cache = events::MachineCache::default();
    let instances = json!({"running_inst_ids":[],"disabled_inst_ids":[]});
    let info = json!({"networks":{}});
    let success = || events::MachineSample {
        instances: Ok(instances.clone()),
        info: Some(Ok(info.clone())),
    };
    let failure = || events::MachineSample {
        instances: Err(RemoteClientError::Other("transient".into())),
        info: None,
    };
    let frames = [success(), success(), failure(), failure(), success()]
        .into_iter()
        .flat_map(move |sample| cache.update(sample))
        .map(Ok::<_, std::convert::Infallible>);
    let mut stream = Sse::new(futures::stream::iter(frames))
        .into_response()
        .into_body()
        .into_data_stream();
    assert_eq!(next_event(&mut stream, "instances").await, instances);
    assert_eq!(next_event(&mut stream, "network_info").await, info);
    assert_eq!(
        next_event(&mut stream, "stream_error").await["offline"],
        false
    );
    assert_eq!(next_event(&mut stream, "instances").await, instances);
    assert_eq!(next_event(&mut stream, "network_info").await, info);
    assert_closed(&mut stream).await;
}

#[tokio::test]
async fn partial_machine_rpc_failure_preserves_instances_and_replays_recovered_info() {
    use axum::response::{IntoResponse, Sse};
    use easytier_core::management::remote_client::RemoteClientError;
    let mut cache = events::MachineCache::default();
    let instances = json!({"running_inst_ids":[Uuid::nil()],"disabled_inst_ids":[]});
    let info = json!({"networks":{"inst":{"running":true}}});
    let partial_fail = || events::MachineSample {
        instances: Ok(instances.clone()),
        info: Some(Err(RemoteClientError::Other("info timeout".into()))),
    };
    let success = || events::MachineSample {
        instances: Ok(instances.clone()),
        info: Some(Ok(info.clone())),
    };
    // Initial partial failure must still emit instances alongside stream_error,
    // then recover cleanly and also replay identical info after a later failure.
    let frames = [partial_fail(), success(), partial_fail(), success()]
        .into_iter()
        .flat_map(move |sample| cache.update(sample))
        .map(Ok::<_, std::convert::Infallible>);
    let mut stream = Sse::new(futures::stream::iter(frames))
        .into_response()
        .into_body()
        .into_data_stream();
    assert_eq!(next_event(&mut stream, "instances").await, instances);
    assert_eq!(
        next_event(&mut stream, "stream_error").await["offline"],
        false
    );
    assert_eq!(next_event(&mut stream, "network_info").await, info);
    assert_eq!(
        next_event(&mut stream, "stream_error").await["offline"],
        false
    );
    assert_eq!(next_event(&mut stream, "network_info").await, info);
    assert_closed(&mut stream).await;
}

#[tokio::test]
async fn offline_stream_reports_empty_instances_and_one_error() {
    let server = Server::new("", false, false).await;
    let (user, cookie) = server.login("machine-user").await;
    let id = Uuid::new_v4();
    let mut stream = server
        .stream(
            &format!("machines/{id}/events?inst_id={id}&interval_ms=1"),
            &cookie,
        )
        .await;
    assert_eq!(
        next_event(&mut stream, "instances").await,
        json!({"running_inst_ids":[],"disabled_inst_ids":[]})
    );
    let error = next_event(&mut stream, "stream_error").await;
    assert_eq!(error["offline"], true);
    assert!(error["message"].is_string());
    server.db.events.notify_machine_runtime(user, id);
    assert!(
        timeout(Duration::from_millis(100), stream.next())
            .await
            .is_err()
    );
    drop(stream);
    assert!(!server.db.events.has_subscribers());
}

#[tokio::test]
async fn shares_validate_payload_scope_ownership_and_limit_public_reads() {
    let server = Server::new("", false, false).await;
    let (_, owner) = server.login("owner").await;
    let (_, other) = server.login("other").await;
    let invalid = json!({"kind":"config", "toml_config":"[invalid"});
    assert_eq!(
        server
            .request("POST", "shares", &owner, invalid)
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    let text = "hostname = 'shared'";
    let request = json!({"kind":"config", "name":"test", "toml_config":text,"max_uses":2});
    assert_eq!(
        server
            .request("POST", "shares", "", request.clone())
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    let created = server.request("POST", "shares", &owner, request).await;
    assert_eq!(created.status(), StatusCode::CREATED);
    let ticket = body(created).await;
    let code = ticket["code"].as_str().unwrap();
    assert_eq!(code.len(), 22);
    let path = format!("shares/{code}");
    assert_eq!(
        body(server.request("GET", "shares", &owner, Value::Null).await).await["shares"][0],
        ticket
    );
    assert_eq!(
        body(server.request("GET", "shares", &other, Value::Null).await).await["shares"],
        json!([])
    );
    assert_eq!(
        server
            .request("DELETE", &path, &other, Value::Null)
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    for remaining in [1, 0] {
        let response = server.request("GET", &path, "", Value::Null).await;
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        let payload = body(response).await;
        assert_eq!(payload["remaining_uses"], remaining);
        assert_eq!(payload["toml_config"], text);
        assert_eq!(payload["config"]["hostname"], "shared");
    }
    assert_eq!(
        server.request("GET", &path, "", Value::Null).await.status(),
        StatusCode::NOT_FOUND
    );
    let enroll = json!({"kind":"enroll", "config_server_url":"udp://localhost:22020"});
    let ticket = body(server.request("POST", "shares", &owner, enroll).await).await;
    let path = format!("shares/{}", ticket["code"].as_str().unwrap());
    assert_eq!(
        server
            .request("DELETE", &path, &owner, Value::Null)
            .await
            .status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        server.request("GET", &path, "", Value::Null).await.status(),
        StatusCode::NOT_FOUND
    );
}
