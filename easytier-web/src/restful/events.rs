//! Per-connection SSE streams. The response owns its receiver, timers and in-flight
//! queries, so disconnecting cancels work without a background polling task.
use std::{convert::Infallible, sync::Arc, time::Duration};

use axum::{
    Extension, Router,
    extract::{Path, Query, State},
    response::{
        IntoResponse, Response, Sse,
        sse::{Event, KeepAlive},
    },
    routing::get,
};
use easytier_core::management::remote_client::{RemoteClientError, RemoteClientManager};
use futures::{Stream, StreamExt, stream};
use serde_json::{Value, json};
use tokio::{
    sync::broadcast::{self, error::RecvError},
    time::{self, Instant, Interval, MissedTickBehavior},
};
use uuid::Uuid;

use super::{
    AppState, AppStateInner, CentralNetworkService, ConsoleInfoConfig, HttpHandleError, NetworkApi,
    SqliteStore, UserIdInDb, authed_user_id,
    central_network::CentralNetworkApi,
    users::{AuthSession, StreamSession},
};

#[derive(Debug, Clone)]
pub struct EventHub(broadcast::Sender<WorkspaceEvent>);

#[derive(Debug, Clone, Copy)]
pub struct WorkspaceEvent {
    pub user_id: UserIdInDb,
    pub kind: WorkspaceEventKind,
}

#[derive(Debug, Clone, Copy)]
pub enum WorkspaceEventKind {
    Devices,
    Networks { network_id: Option<Uuid> },
    Blocked,
    MachineRuntime { machine_id: Uuid },
    SessionInvalidated,
}

impl Default for EventHub {
    fn default() -> Self {
        Self(broadcast::channel(128).0)
    }
}

impl EventHub {
    pub fn subscribe(&self) -> broadcast::Receiver<WorkspaceEvent> {
        self.0.subscribe()
    }

    pub fn has_subscribers(&self) -> bool {
        self.0.receiver_count() != 0
    }

    fn notify(&self, user_id: UserIdInDb, kind: WorkspaceEventKind) {
        if self.has_subscribers() {
            let _ = self.0.send(WorkspaceEvent { user_id, kind });
        }
    }

    pub(super) fn notify_session_invalidated(&self, user_id: UserIdInDb) {
        self.notify(user_id, WorkspaceEventKind::SessionInvalidated);
    }

    pub fn notify_devices(&self, user_id: UserIdInDb) {
        self.notify(user_id, WorkspaceEventKind::Devices);
    }

    pub fn notify_networks(&self, user_id: UserIdInDb, network_id: Option<Uuid>) {
        self.notify(user_id, WorkspaceEventKind::Networks { network_id });
    }

    pub fn notify_blocked(&self, user_id: UserIdInDb) {
        self.notify(user_id, WorkspaceEventKind::Blocked);
    }

    pub fn notify_machine_runtime(&self, user_id: UserIdInDb, machine_id: Uuid) {
        self.notify(user_id, WorkspaceEventKind::MachineRuntime { machine_id });
    }

    pub fn notify_runtime_change(&self, user_id: UserIdInDb, machine_id: Uuid) {
        self.notify_devices(user_id);
        self.notify_machine_runtime(user_id, machine_id);
    }

    pub fn notify_network_change(&self, user_id: UserIdInDb, network_id: Uuid) {
        self.notify_networks(user_id, Some(network_id));
        self.notify_devices(user_id);
    }
}

pub(super) fn router() -> Router<AppStateInner> {
    Router::new()
        .route("/api/v1/events", get(workspace))
        .route("/api/v1/machines/{machine-id}/events", get(machine))
}

fn response(
    session: Arc<StreamSession>,
    events: impl Stream<Item = Vec<Event>> + Send + 'static,
) -> Response {
    // Listen independently of the refresh loop so logout can cancel in-flight
    // RPCs, even when no data is changing or a debounce window is open.
    let mut signals = session.backend.db().events.subscribe();
    let guard = session.clone();
    let invalidated = async move {
        loop {
            match signals.recv().await {
                Ok(WorkspaceEvent {
                    user_id,
                    kind: WorkspaceEventKind::SessionInvalidated,
                }) if user_id == guard.user_id => {}
                Ok(_) => continue,
                Err(RecvError::Lagged(_)) => {}
                Err(RecvError::Closed) => return,
            }
            if !guard.valid().await {
                return;
            }
        }
    };
    // Validate empty ticks too. Recheck each queued frame under backpressure.
    let stream = stream::unfold(
        (Box::pin(events), Vec::new().into_iter(), session),
        |(mut batches, mut pending, session)| async move {
            loop {
                if pending.len() == 0 {
                    pending = batches.next().await?.into_iter();
                }
                if !session.valid().await {
                    return None;
                }
                if let Some(frame) = pending.next() {
                    return Some((Ok::<_, Infallible>(frame), (batches, pending, session)));
                }
            }
        },
    )
    .take_until(invalidated);
    let sse = Sse::new(stream).keep_alive(
        KeepAlive::new()
            .interval(Duration::from_secs(15))
            .text("ping"),
    );
    (
        [
            ("cache-control", "no-cache, no-transform"),
            ("x-accel-buffering", "no"),
        ],
        sse,
    )
        .into_response()
}

fn event(name: &str, data: &Value) -> Event {
    Event::default().event(name).data(data.to_string())
}

fn changed(batch: &mut Vec<Event>, name: &str, last: &mut Value, next: Value) {
    if *last != next {
        batch.push(event(name, &next));
        *last = next;
    }
}

struct Subscription {
    manager: AppStateInner,
    session: Arc<StreamSession>,
    rx: broadcast::Receiver<WorkspaceEvent>,
    timer: Interval,
}

impl Subscription {
    async fn new(
        manager: AppStateInner,
        auth: AuthSession,
        session: tower_sessions::Session,
        store: SqliteStore,
        period: Duration,
    ) -> Result<Self, HttpHandleError> {
        let session = Arc::new(StreamSession {
            user_id: authed_user_id(&auth).await?,
            id: session.id().ok_or_else(|| {
                (
                    axum::http::StatusCode::UNAUTHORIZED,
                    axum::Json(super::other_error("Missing session")),
                )
            })?,
            store,
            backend: auth.backend().clone(),
        });
        let rx = manager.events().subscribe();
        let mut timer = time::interval_at(Instant::now() + period, period);
        timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
        Ok(Self {
            manager,
            session,
            rx,
            timer,
        })
    }

    // None is a full refresh, including when the bounded queue overflowed.
    async fn next(&mut self) -> Option<WorkspaceEventKind> {
        loop {
            tokio::select! {
                _ = self.timer.tick() => return None,
                result = self.rx.recv() => match result {
                    Ok(e) if e.user_id == self.session.user_id => return Some(e.kind),
                    Ok(_) => continue,
                    Err(RecvError::Lagged(_)) => return None,
                    Err(RecvError::Closed) => unreachable!("manager retains the sender"),
                }
            }
        }
    }
}

#[derive(Default)]
struct Dirty {
    machines: bool,
    networks: bool,
    force_networks: bool,
    blocked: bool,
}

impl Dirty {
    fn mark(&mut self, kind: Option<WorkspaceEventKind>, webhook: bool) {
        match kind {
            None => {
                self.machines = true;
                self.networks = !webhook;
                self.blocked = !webhook;
            }
            Some(WorkspaceEventKind::Devices) => {
                self.machines = true;
                // Network summaries include the online member count.
                self.networks = !webhook;
            }
            Some(WorkspaceEventKind::Networks { .. }) => {
                // Detail-only changes (credentials, overrides) do not alter summaries.
                self.networks = !webhook;
                self.force_networks = !webhook;
            }
            Some(WorkspaceEventKind::Blocked) => self.blocked = !webhook,
            Some(
                WorkspaceEventKind::MachineRuntime { .. } | WorkspaceEventKind::SessionInvalidated,
            ) => {}
        }
    }
}

struct Workspace {
    sub: Subscription,
    service: Arc<CentralNetworkService>,
    webhook: bool,
    machines: Value,
    networks: Value,
    blocked: Value,
}

impl Workspace {
    async fn machines(&self) -> Result<Value, HttpHandleError> {
        let machines = NetworkApi::query_machines(
            &self.sub.manager,
            &self.service,
            self.sub.session.user_id,
            self.webhook,
        )
        .await?;
        let mut payload = json!(machines);
        payload["summary"] = json!(machines.summary());
        Ok(payload)
    }

    async fn networks(&self) -> Result<Value, HttpHandleError> {
        if self.webhook {
            return Ok(json!({"networks": []}));
        }
        Ok(json!(
            CentralNetworkApi::query_networks(&self.service, self.sub.session.user_id).await?
        ))
    }

    async fn blocked(&self) -> Result<Value, HttpHandleError> {
        if self.webhook {
            return Ok(json!({"blocked": []}));
        }
        Ok(json!(
            NetworkApi::query_blocked(&self.service, self.sub.session.user_id).await?
        ))
    }

    async fn snapshot(&mut self) -> Result<Event, HttpHandleError> {
        self.machines = self.machines().await?;
        self.networks = self.networks().await?;
        self.blocked = self.blocked().await?;
        let mut snapshot = self.machines.clone();
        snapshot["networks"] = self.networks["networks"].clone();
        snapshot["blocked"] = self.blocked["blocked"].clone();
        Ok(event("snapshot", &snapshot))
    }

    async fn updates(&mut self) -> Result<Vec<Event>, HttpHandleError> {
        let mut dirty = Dirty::default();
        while !dirty.machines && !dirty.networks && !dirty.blocked {
            dirty.mark(self.sub.next().await, self.webhook);
        }
        let deadline = Instant::now() + Duration::from_millis(150);
        while let Ok(kind) = time::timeout_at(deadline, self.sub.next()).await {
            dirty.mark(kind, self.webhook);
            if Instant::now() >= deadline {
                break;
            }
        }
        let mut batch = Vec::new();
        if dirty.machines {
            let next = self.machines().await?;
            changed(&mut batch, "machines", &mut self.machines, next);
        }
        if dirty.networks {
            let next = self.networks().await?;
            if dirty.force_networks || self.networks != next {
                batch.push(event("networks", &next));
                self.networks = next;
            }
        }
        if dirty.blocked {
            let next = self.blocked().await?;
            changed(&mut batch, "blocked", &mut self.blocked, next);
        }
        Ok(batch)
    }
}

async fn workspace(
    auth: AuthSession,
    session: tower_sessions::Session,
    Extension(store): Extension<SqliteStore>,
    State(manager): AppState,
    Extension(config): Extension<ConsoleInfoConfig>,
    Extension(service): Extension<Arc<CentralNetworkService>>,
) -> Result<Response, HttpHandleError> {
    let sub = Subscription::new(manager, auth, session, store, Duration::from_secs(30)).await?;
    let guard = sub.session.clone();
    let mut state = Workspace {
        sub,
        service,
        webhook: config.webhook_auth,
        machines: Value::Null,
        networks: Value::Null,
        blocked: Value::Null,
    };
    let snapshot = state.snapshot().await?;
    let updates = stream::unfold(state, |mut state| async move {
        match state.updates().await {
            Ok(batch) => Some((batch, state)),
            Err((_, error)) => {
                tracing::warn!(
                    ?error,
                    "workspace refresh failed; reconnect for a fresh snapshot"
                );
                None
            }
        }
    });
    Ok(response(
        guard,
        stream::iter([vec![snapshot]]).chain(updates),
    ))
}

#[derive(serde::Deserialize)]
struct MachineQuery {
    inst_id: Option<Uuid>,
    interval_ms: Option<u64>,
}

struct Machine {
    sub: Subscription,
    machine_id: Uuid,
    inst_id: Option<Uuid>,
    cache: MachineCache,
}

#[derive(Default)]
pub(super) struct MachineCache {
    instances: Value,
    info: Value,
    error: Value,
}

impl Machine {
    async fn wait(&mut self) {
        loop {
            match self.sub.next().await {
                None | Some(WorkspaceEventKind::Devices) => break,
                Some(WorkspaceEventKind::MachineRuntime { machine_id })
                    if machine_id == self.machine_id =>
                {
                    break;
                }
                _ => continue,
            }
        }
        // Device and runtime invalidations often arrive as a pair. Fold all
        // currently pending invalidations into the upcoming full RPC refresh.
        if !self.sub.rx.is_empty() {
            self.sub.rx = self.sub.rx.resubscribe();
        }
    }

    async fn refresh(&self) -> MachineSample {
        let key = (self.sub.session.user_id, self.machine_id);
        let instances = self
            .sub
            .manager
            .handle_list_network_instance_ids(key)
            .await
            .map(|list| json!(list));
        let info = match (&instances, self.inst_id) {
            (Ok(_), Some(id)) => Some(
                self.sub
                    .manager
                    .handle_collect_network_info(key, Some(vec![id]))
                    .await
                    .map(|info| json!(info)),
            ),
            _ => None,
        };
        MachineSample { instances, info }
    }

    async fn updates(&mut self) -> Vec<Event> {
        if !self.cache.instances.is_null() || !self.cache.error.is_null() {
            self.wait().await;
        }
        let sample = self.refresh().await;
        self.cache.update(sample)
    }
}

pub(super) struct MachineSample {
    pub instances: Result<Value, RemoteClientError<sea_orm::DbErr>>,
    pub info: Option<Result<Value, RemoteClientError<sea_orm::DbErr>>>,
}

impl MachineCache {
    fn record_error(
        &mut self,
        batch: &mut Vec<Event>,
        error: RemoteClientError<sea_orm::DbErr>,
        invalidate_instances: bool,
    ) {
        let offline = matches!(error, RemoteClientError::ClientNotFound);
        self.info = Value::Null;
        if offline {
            changed(
                batch,
                "instances",
                &mut self.instances,
                json!({"running_inst_ids": [], "disabled_inst_ids": []}),
            );
        } else if invalidate_instances {
            self.instances = Value::Null;
        }
        changed(
            batch,
            "stream_error",
            &mut self.error,
            json!({"message": error.to_string(), "offline": offline}),
        );
    }

    pub(super) fn update(&mut self, sample: MachineSample) -> Vec<Event> {
        let mut batch = Vec::new();
        match (sample.instances, sample.info) {
            (Ok(_), Some(Err(error @ RemoteClientError::ClientNotFound))) => {
                self.record_error(&mut batch, error, true);
            }
            (Ok(instances), info) => {
                changed(&mut batch, "instances", &mut self.instances, instances);
                match info {
                    None => self.error = Value::Null,
                    Some(Ok(info)) => {
                        self.error = Value::Null;
                        changed(&mut batch, "network_info", &mut self.info, info);
                    }
                    Some(Err(error)) => self.record_error(&mut batch, error, false),
                }
            }
            (Err(error), _) => self.record_error(&mut batch, error, true),
        }
        batch
    }
}

async fn machine(
    auth: AuthSession,
    session: tower_sessions::Session,
    Extension(store): Extension<SqliteStore>,
    State(manager): AppState,
    Path(machine_id): Path<Uuid>,
    Query(query): Query<MachineQuery>,
) -> Result<Response, HttpHandleError> {
    let period = Duration::from_millis(query.interval_ms.unwrap_or(2000).clamp(1000, 10000));
    let sub = Subscription::new(manager, auth, session, store, period).await?;
    let guard = sub.session.clone();
    let state = Machine {
        sub,
        machine_id,
        inst_id: query.inst_id,
        cache: MachineCache::default(),
    };
    Ok(response(
        guard,
        stream::unfold(state, |mut state| async move {
            Some((state.updates().await, state))
        }),
    ))
}
