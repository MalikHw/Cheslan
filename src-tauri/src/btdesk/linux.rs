use super::*;
use bluer::{rfcomm::{Profile, ProfileHandle, Role}, Address, Adapter, AdapterEvent, Session, Uuid};
use futures_util::StreamExt;
use std::str::FromStr;
use tokio::sync::{oneshot, Mutex as AsyncMutex};

const SCAN_SECS: u64 = 10;
const PROBE_SECS: u64 = 10;

type Waiters = Arc<Mutex<HashMap<Address, oneshot::Sender<bluer::rfcomm::Stream>>>>;

pub struct Platform {
    server: AsyncMutex<Option<JoinHandle<()>>>,
    waiters: Waiters,
}

fn uuid() -> Uuid {
    Uuid::from_u128(SERVICE_UUID)
}

async fn adapter() -> Result<(Session, Adapter), String> {
    let s = Session::new().await.map_err(|e| e.to_string())?;
    let a = s.default_adapter().await.map_err(|e| e.to_string())?;
    Ok((s, a))
}

impl Platform {
    pub fn new() -> Self {
        Self { server: AsyncMutex::new(None), waiters: Arc::new(Mutex::new(HashMap::new())) }
    }

    pub async fn available(&self) -> bool {
        adapter().await.is_ok()
    }

    pub async fn prepare(&self) -> bool {
        let Ok((_s, a)) = adapter().await else { return false };
        if a.is_powered().await.unwrap_or(false) {
            return true;
        }
        a.set_powered(true).await.is_ok()
    }

    pub async fn start_server(&self, on_incoming: OnIncoming) -> Result<(), String> {
        let mut slot = self.server.lock().await;
        if slot.as_ref().map_or(false, |j| !j.is_finished()) {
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
        let mut handle: ProfileHandle = session.register_profile(profile).await.map_err(|e| e.to_string())?;
        let waiters = self.waiters.clone();
        *slot = Some(tokio::spawn(async move {
            let _session = session; // dropping it would unregister the profile
            while let Some(req) = handle.next().await {
                let addr = req.device();
                let Ok(stream) = req.accept() else { continue };
                // somebody we are dialing right now
                let waiter = waiters.lock().unwrap().remove(&addr);
                match waiter {
                    Some(tx) => { let _ = tx.send(stream); }
                    None => on_incoming(Box::new(stream)),
                }
            }
        }));
        Ok(())
    }

    pub async fn stop_server(&self) {
        if let Some(j) = self.server.lock().await.take() {
            j.abort(); // drops the profile handle + session, which removes the SDP record
        }
    }

    pub async fn scan(&self, on_device: OnDevice) {
        let Ok((_s, a)) = adapter().await else { return };
        let _ = a.set_powered(true).await;
        let mut found: Vec<Address> = a.device_addresses().await.unwrap_or_default();
        if let Ok(mut events) = a.discover_devices().await {
            let _ = tokio::time::timeout(Duration::from_secs(SCAN_SECS), async {
                while let Some(ev) = events.next().await {
                    if let AdapterEvent::DeviceAdded(addr) = ev {
                        if !found.contains(&addr) { found.push(addr); }
                    }
                }
            }).await;
        }
        // dropping the stream stops discovery, which has to be off before connecting

        for addr in found {
            let Ok(dev) = a.device(addr) else { continue };
            if !plausible(&dev).await { continue; }
            if self.probe(addr).await {
                let name = dev.alias().await.ok().filter(|n| !n.is_empty()).unwrap_or_else(|| addr.to_string());
                on_device(name, addr.to_string());
            }
        }
    }

    async fn probe(&self, addr: Address) -> bool {
        // links come back through the registered profile. if the server isn't running there is nothing to ask with
        if self.server.lock().await.is_none() { return false; }
        matches!(self.open(addr).await, Ok(_))
    }

    async fn open(&self, addr: Address) -> Result<bluer::rfcomm::Stream, String> {
        let (_s, a) = adapter().await?;
        let dev = a.device(addr).map_err(|e| e.to_string())?;
        let (tx, rx) = oneshot::channel();
        self.waiters.lock().unwrap().insert(addr, tx);
        let res = tokio::time::timeout(Duration::from_secs(PROBE_SECS), async {
            dev.connect_profile(&uuid()).await.map_err(|e| e.to_string())?;
            rx.await.map_err(|_| "no link".to_string())
        }).await;
        self.waiters.lock().unwrap().remove(&addr);
        match res {
            Ok(r) => r,
            Err(_) => Err("timed out".into()),
        }
    }

    pub async fn make_discoverable(&self) -> Result<(), String> {
        let (_s, a) = adapter().await?;
        a.set_powered(true).await.map_err(|e| e.to_string())?;
        a.set_discoverable_timeout(300).await.map_err(|e| e.to_string())?;
        a.set_discoverable(true).await.map_err(|e| e.to_string())
    }

    pub async fn dial(&self, address: &str) -> Result<BoxLink, String> {
        let addr = Address::from_str(address).map_err(|e| e.to_string())?;
        if self.server.lock().await.is_none() { return Err("Bluetooth Mode isn't running".into()); }
        let s = self.open(addr).await?;
        Ok(Box::new(s))
    }

    pub async fn name_of(&self, address: &str) -> Option<String> {
        let addr = Address::from_str(address).ok()?;
        let (_s, a) = adapter().await.ok()?;
        a.device(addr).ok()?.alias().await.ok()
    }
}

/// hide headphones, watches, speakers... unknown classes are kept
async fn plausible(dev: &bluer::Device) -> bool {
    match dev.class().await {
        Ok(Some(c)) => matches!((c >> 8) & 0x1f, 0x01 | 0x02 | 0x00 | 0x1f), // computer, phone, misc, uncategorized
        _ => true,
    }
}