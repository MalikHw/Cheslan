use super::*;
use bluer::{
    rfcomm::{Profile, ProfileHandle, Role},
    Address, Adapter, AdapterEvent, Session, Uuid,
};
use futures_util::{stream, StreamExt};
use std::{
    collections::{HashMap, HashSet},
    str::FromStr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tokio::sync::oneshot;

const SCAN_SECS: u64 = 10;
const CONNECT_TIMEOUT_SECS: u64 = 10;
const MAX_CONCURRENT_PROBES: usize = 4;

type Waiters = Arc<Mutex<HashMap<Address, oneshot::Sender<bluer::rfcomm::Stream>>>>;

fn lock_waiters(w: &Waiters) -> std::sync::MutexGuard<'_, HashMap<Address, oneshot::Sender<bluer::rfcomm::Stream>>> {
    w.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub struct Platform {
    conn: tokio::sync::OnceCell<(Session, Adapter)>,
    server: tokio::sync::Mutex<Option<JoinHandle<()>>>,
    server_running: Arc<AtomicBool>,
    waiters: Waiters,
}

fn uuid() -> Uuid {
    Uuid::from_u128(SERVICE_UUID)
}

impl Platform {
    pub fn new() -> Self {
        Self {
            conn: tokio::sync::OnceCell::new(),
            server: tokio::sync::Mutex::new(None),
            server_running: Arc::new(AtomicBool::new(false)),
            waiters: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    async fn adapter(&self) -> Result<&Adapter, String> {
        let (_s, a) = self
            .conn
            .get_or_try_init(|| async {
                let s = Session::new().await.map_err(|e| e.to_string())?;
                let a = s.default_adapter().await.map_err(|e| e.to_string())?;
                Ok::<_, String>((s, a))
            })
            .await?;
        Ok(a)
    }

    pub async fn reset_conn(&self) {}

    pub async fn available(&self) -> bool {
        self.adapter().await.is_ok()
    }

    pub async fn prepare(&self) -> bool {
        let Ok(a) = self.adapter().await else { return false };
        if a.is_powered().await.unwrap_or(false) {
            return true;
        }
        a.set_powered(true).await.is_ok()
    }

    pub async fn start_server(&self, on_incoming: OnIncoming) -> Result<(), String> {
        let mut slot = self.server.lock().await;
        if slot.as_ref().is_some_and(|j| !j.is_finished()) {
            return Ok(());
        }

        let session = Session::new().await.map_err(|e| e.to_string())?;
        let profile = Profile {
            uuid: uuid(),
            name: Some("ChesLan".into()),
            role: Some(Role::Server),
            require_authentication: Some(false),
            require_authorization: Some(false),
            auto_connect: Some(false),
            ..Default::default()
        };
        let mut handle: ProfileHandle =
            session.register_profile(profile).await.map_err(|e| e.to_string())?;

        let waiters = self.waiters.clone();
        let running = self.server_running.clone();
        running.store(true, Ordering::Release);

        *slot = Some(tokio::spawn(async move {
            let _session = session;
            while let Some(req) = handle.next().await {
                let addr = req.device();
                let Ok(stream) = req.accept() else { continue };
                let waiter = lock_waiters(&waiters).remove(&addr);
                match waiter {
                    Some(tx) => {
                        let _ = tx.send(stream);
                    }
                    None => on_incoming(Box::new(stream)),
                }
            }
            running.store(false, Ordering::Release);
        }));
        Ok(())
    }

    pub async fn stop_server(&self) {
        if let Some(j) = self.server.lock().await.take() {
            j.abort();
        }
        self.server_running.store(false, Ordering::Release);
    }

    fn server_is_running(&self) -> bool {
        self.server_running.load(Ordering::Acquire)
    }

    pub async fn scan(&self, on_device: OnDevice) {
        let Ok(a) = self.adapter().await else { return };
        let _ = a.set_powered(true).await;

        let mut found: HashSet<Address> = a.device_addresses().await.unwrap_or_default().into_iter().collect();

        if let Ok(mut events) = a.discover_devices().await {
            let _ = tokio::time::timeout(Duration::from_secs(SCAN_SECS), async {
                while let Some(ev) = events.next().await {
                    if let AdapterEvent::DeviceAdded(addr) = ev {
                        found.insert(addr);
                    }
                }
            })
            .await;
            drop(events);
        }

        // probe plausibility + liveness concurrently, bounded
        let found: Vec<Address> = found.into_iter().collect();
        stream::iter(found)
            .map(|addr| async move {
                let a = self.adapter().await.ok()?;
                let dev = a.device(addr).ok()?;
                if !plausible(&dev).await {
                    return None;
                }
                if !self.probe(addr).await {
                    return None;
                }
                let name = dev
                    .alias()
                    .await
                    .ok()
                    .filter(|n| !n.is_empty())
                    .unwrap_or_else(|| addr.to_string());
                Some((name, addr))
            })
            .buffer_unordered(MAX_CONCURRENT_PROBES)
            .for_each(|res| async {
                if let Some((name, addr)) = res {
                    on_device(name, addr.to_string());
                }
            })
            .await;
    }

    async fn probe(&self, addr: Address) -> bool {
        if !self.server_is_running() {
            return false;
        }
        self.open(addr).await.is_ok()
    }

    async fn open(&self, addr: Address) -> Result<bluer::rfcomm::Stream, String> {
        let a = self.adapter().await?;
        let dev = a.device(addr).map_err(|e| e.to_string())?;

        let (tx, rx) = oneshot::channel();
        lock_waiters(&self.waiters).insert(addr, tx);

        let res = tokio::time::timeout(Duration::from_secs(CONNECT_TIMEOUT_SECS), async {
            dev.connect_profile(&uuid()).await.map_err(|e| e.to_string())?;
            rx.await.map_err(|_| "no link".to_string())
        })
        .await;
        lock_waiters(&self.waiters).remove(&addr);

        match res {
            Ok(r) => r,
            Err(_) => Err("timed out".into()),
        }
    }

    pub async fn make_discoverable(&self) -> Result<(), String> {
        let a = self.adapter().await?;
        a.set_powered(true).await.map_err(|e| e.to_string())?;
        a.set_discoverable_timeout(300).await.map_err(|e| e.to_string())?;
        a.set_discoverable(true).await.map_err(|e| e.to_string())
    }

    pub async fn dial(&self, address: &str) -> Result<BoxLink, String> {
        if !self.server_is_running() {
            return Err("Bluetooth Mode isn't running".into());
        }
        let addr = Address::from_str(address).map_err(|e| e.to_string())?;
        let s = self.open(addr).await?;
        Ok(Box::new(s))
    }

    pub async fn name_of(&self, address: &str) -> Option<String> {
        let addr = Address::from_str(address).ok()?;
        let a = self.adapter().await.ok()?;
        a.device(addr).ok()?.alias().await.ok()
    }
}

async fn plausible(dev: &bluer::Device) -> bool {
    const COMPUTER: u32 = 0x01;
    const PHONE: u32 = 0x02;
    const MISC: u32 = 0x00;
    const UNCATEGORIZED: u32 = 0x1f;

    match dev.class().await {
        Ok(Some(c)) => matches!(
            (c >> 8) & 0x1f,
            COMPUTER | PHONE | MISC | UNCATEGORIZED
        ),
        _ => true,
    }
}