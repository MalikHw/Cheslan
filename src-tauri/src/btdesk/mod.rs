use serde_json::{json, Value};
use std::{collections::HashMap, future::Future, pin::Pin, sync::{Arc, Mutex}, time::Duration};
use tokio::{
    io::{copy_bidirectional, AsyncRead, AsyncWrite, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
    time::{interval_at, sleep, Instant},
};

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod platform;
#[cfg(windows)]
#[path = "win.rs"]
mod platform;
#[cfg(not(any(target_os = "linux", windows)))]
#[path = "stub.rs"]
mod platform;

pub const SERVICE_UUID: u128 = 0x6f1d5a4e_7c2b_4c3a_9d0e_4348534c414e;

const DIAL_ATTEMPTS: u32 = 2;

pub trait Link: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Link for T {}
pub type BoxLink = Box<dyn Link>;
pub type BoxFut<T> = Pin<Box<dyn Future<Output = T> + Send>>;
pub type Emit = Arc<dyn Fn(Value) + Send + Sync>;
pub type OnIncoming = Arc<dyn Fn(BoxLink) + Send + Sync>;
// called for every device that is confirmed to have ChesLan open (name, address)
pub type OnDevice = Arc<dyn Fn(String, String) + Send + Sync>;

#[derive(Default)]
struct Tasks {
    scan: Option<JoinHandle<()>>,
    bridges: HashMap<String, (u16, JoinHandle<()>)>,
}

pub struct BtDesk {
    emit: Emit,
    plat: Arc<platform::Platform>,
    tasks: Mutex<Tasks>,
}

impl BtDesk {
    pub fn new(emit: Emit) -> Self {
        Self { emit, plat: Arc::new(platform::Platform::new()), tasks: Mutex::new(Tasks::default()) }
    }

    pub async fn available(&self) -> bool {
        self.plat.available().await
    }

    pub async fn prepare(&self) -> bool {
        self.plat.prepare().await
    }

    pub async fn start_server(&self, game_port: u16) -> Result<(), String> {
        let h = tokio::runtime::Handle::current();
        let on_incoming: OnIncoming = Arc::new(move |link| {
            h.spawn(forward_to_game(link, game_port));
        });
        self.plat.start_server(on_incoming).await
    }

    pub async fn stop_server(&self) {
        self.plat.stop_server().await;
        let mut t = self.tasks.lock().unwrap();
        for (_, (_, j)) in t.bridges.drain() {
            j.abort();
        }
    }

    pub async fn scan(&self) {
        self.stop_scan_quiet();
        let plat = self.plat.clone();
        let emit = self.emit.clone();
        let handle = tokio::spawn(async move {
            emit(json!({"type": "scan", "running": true}));
            let e2 = emit.clone();
            let on_device: OnDevice = Arc::new(move |name, address| {
                e2(json!({"type": "device", "name": name, "address": address, "bonded": false, "known": true}));
            });
            plat.scan(on_device).await;
            emit(json!({"type": "scan", "running": false}));
        });
        self.tasks.lock().unwrap().scan = Some(handle);
    }

    pub fn stop_scan(&self) {
        self.stop_scan_quiet();
        (self.emit)(json!({"type": "scan", "running": false}));
    }

    fn stop_scan_quiet(&self) {
        if let Some(j) = self.tasks.lock().unwrap().scan.take() {
            j.abort();
        }
    }

    pub async fn make_discoverable(&self) {
        let granted = self.plat.make_discoverable().await.is_ok();
        (self.emit)(json!({"type": "discoverable", "granted": granted}));
    }

    pub async fn connect(&self, address: String) -> u16 {
        if let Some((port, j)) = self.tasks.lock().unwrap().bridges.get(&address) {
            if !j.is_finished() {
                return *port;
            }
        }
        let Ok(listener) = TcpListener::bind(("127.0.0.1", 0)).await else { return 0 };
        let Ok(local) = listener.local_addr() else { return 0 };
        let (plat, emit, addr) = (self.plat.clone(), self.emit.clone(), address.clone());
        let j = tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                tokio::spawn(dial_and_pump(plat.clone(), emit.clone(), addr.clone(), tcp));
            }
        });
        self.tasks.lock().unwrap().bridges.insert(address, (local.port(), j));
        local.port()
    }
}

async fn forward_to_game(mut link: BoxLink, game_port: u16) {
    let Ok(mut tcp) = TcpStream::connect(("127.0.0.1", game_port)).await else { return };
    let _ = tcp.set_nodelay(true);
    let _ = copy_bidirectional(&mut link, &mut tcp).await;
}

fn ping_frame() -> Vec<u8> {
    let body = br#"{"t":"ping"}"#;
    let mut f = Vec::with_capacity(4 + body.len());
    f.extend_from_slice(&(body.len() as u32).to_be_bytes());
    f.extend_from_slice(body);
    f
}

async fn dial_and_pump(plat: Arc<platform::Platform>, emit: Emit, address: String, mut tcp: TcpStream) {
    let _ = tcp.set_nodelay(true);
    let dial = async {
        let mut last = String::new();
        for attempt in 1..=DIAL_ATTEMPTS {
            match plat.dial(&address).await {
                Ok(l) => return Ok(l),
                Err(e) => last = e,
            }
            if attempt < DIAL_ATTEMPTS {
                sleep(Duration::from_millis(600)).await;
            }
        }
        Err(last)
    };
    tokio::pin!(dial);
    let mut tick = interval_at(Instant::now() + Duration::from_secs(4), Duration::from_secs(4));
    let frame = ping_frame();
    let result: Result<BoxLink, String> = loop {
        tokio::select! {
            r = &mut dial => break r,
            _ = tick.tick() => { if tcp.write_all(&frame).await.is_err() { return; } }
        }
    };
    match result {
        Ok(mut link) => {
            let _ = copy_bidirectional(&mut link, &mut tcp).await;
        }
        Err(_) => {
            let name = plat.name_of(&address).await.unwrap_or_else(|| address.clone());
            emit(json!({"type": "error", "message": format!("couldn't reach {name} over bluetooth. Is ChesLan open there with bluetooth mode on?")}));
        }
    }
}