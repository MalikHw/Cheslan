use super::*;
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt};
use windows::{
    core::{GUID, HSTRING},
    Devices::{
        Bluetooth::{
            BluetoothAdapter, BluetoothCacheMode, BluetoothDevice, BluetoothError,
            Rfcomm::{RfcommServiceId, RfcommServiceProvider},
        },
        Enumeration::DeviceInformation,
        Radios::{Radio, RadioAccessStatus, RadioState},
    },
    Foundation::TypedEventHandler,
    Networking::Sockets::{
        SocketProtectionLevel, StreamSocket, StreamSocketListener,
        StreamSocketListenerConnectionReceivedEventArgs,
    },
    Storage::Streams::{DataReader, DataWriter, InputStreamOptions},
};

const PROTECTION: SocketProtectionLevel =
    SocketProtectionLevel::BluetoothEncryptionAllowNullAuthentication; // no pairing needed

const IO_CHUNK: usize = 4096;
const DUPLEX_BUFFER: usize = 16 * 1024;

struct Server {
    provider: RfcommServiceProvider,
    listener: StreamSocketListener,
}

// WinRT objects are agile; safe to move across threads.
unsafe impl Send for Server {}

pub struct Platform {
    server: Mutex<Option<Server>>,
}

fn service_id() -> windows::core::Result<RfcommServiceId> {
    RfcommServiceId::FromUuid(GUID::from_u128(SERVICE_UUID))
}

fn parse_addr(s: &str) -> Option<u64> {
    let hex: String = s.chars().filter(|c| *c != ':').collect();
    (hex.len() == 12)
        .then(|| u64::from_str_radix(&hex, 16).ok())
        .flatten()
}

fn fmt_addr(a: u64) -> String {
    let b = a.to_be_bytes();
    format!(
        "{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}",
        b[2], b[3], b[4], b[5], b[6], b[7]
    )
}

fn wrap(socket: StreamSocket) -> windows::core::Result<BoxLink> {
    let (mine, theirs) = duplex(DUPLEX_BUFFER);
    let (mut app_rd, mut app_wr) = tokio::io::split(theirs);
    let handle = tokio::runtime::Handle::current();
    let closed = Arc::new(AtomicBool::new(false));

    // Reader: socket -> duplex
    let reader = DataReader::CreateDataReader(&socket.InputStream()?)?;
    reader.SetInputStreamOptions(InputStreamOptions::Partial)?;
    {
        let (handle, closed) = (handle.clone(), closed.clone());
        std::thread::spawn(move || {
            let mut buf = vec![0u8; IO_CHUNK];
            while let Ok(n) = reader.LoadAsync(IO_CHUNK as u32).and_then(|op| op.get()) {
                let n = n as usize;
                if n == 0 || reader.ReadBytes(&mut buf[..n]).is_err() {
                    break;
                }
                if handle
                    .block_on(app_wr.write_all(&buf[..n]))
                    .is_err()
                {
                    break;
                }
            }
            closed.store(true, Ordering::Release);
            let _ = handle.block_on(app_wr.shutdown());
        });
    }

    // Writer: duplex -> socket. Owns the socket so it closes the link on exit.
    let writer = DataWriter::CreateDataWriter(&socket.OutputStream()?)?;
    std::thread::spawn(move || {
        let _keep_alive = socket;
        let mut buf = vec![0u8; IO_CHUNK];
        loop {
            if closed.load(Ordering::Acquire) {
                break;
            }
            let n = match handle.block_on(app_rd.read(&mut buf)) {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            if writer.WriteBytes(&buf[..n]).is_err() {
                break;
            }
            if writer.StoreAsync().and_then(|op| op.get()).is_err() {
                break;
            }
        }
    });

    Ok(Box::new(mine))
}

async fn blocking<T, F>(f: F) -> windows::core::Result<T>
where
    T: Send + 'static,
    F: FnOnce() -> windows::core::Result<T> + Send + 'static,
{
    match tokio::task::spawn_blocking(f).await {
        Ok(r) => r,
        Err(_) => Err(windows::core::Error::from(windows::core::HRESULT(
            0x8000_0001u32 as i32, // E_FAIL-ish: task join error
        ))),
    }
}

fn has_service(dev: &BluetoothDevice) -> windows::core::Result<bool> {
    let res = dev
        .GetRfcommServicesForIdWithCacheModeAsync(&service_id()?, BluetoothCacheMode::Uncached)?
        .get()?;
    Ok(res.Error()? == BluetoothError::Success && res.Services()?.Size()? > 0)
}

impl Platform {
    pub fn new() -> Self {
        Self {
            server: Mutex::new(None),
        }
    }

    pub async fn available(&self) -> bool {
        blocking(|| {
            let adapter = BluetoothAdapter::GetDefaultAsync()?.get()?;
            adapter.IsClassicSupported()
        })
        .await
        .map(|v| v)
        .unwrap_or(false)
    }

    pub async fn prepare(&self) -> bool {
        blocking(|| -> windows::core::Result<bool> {
            let adapter = BluetoothAdapter::GetDefaultAsync()?.get()?;
            let radio = adapter.GetRadioAsync()?.get()?;
            if radio.State()? == RadioState::On {
                return Ok(true);
            }
            if Radio::RequestAccessAsync()?.get()? != RadioAccessStatus::Allowed {
                return Ok(false);
            }
            Ok(radio.SetStateAsync(RadioState::On)?.get()? == RadioAccessStatus::Allowed)
        })
        .await
        .unwrap_or(false)
    }

    pub async fn start_server(&self, on_incoming: OnIncoming) -> Result<(), String> {
        if self.server.lock().unwrap().is_some() {
            return Ok(());
        }

        let server = blocking(move || -> windows::core::Result<Server> {
            let id = service_id()?;
            let provider = RfcommServiceProvider::CreateAsync(&id)?.get()?;
            let listener = StreamSocketListener::new()?;
            listener.ConnectionReceived(
                &TypedEventHandler::<
                    StreamSocketListener,
                    StreamSocketListenerConnectionReceivedEventArgs,
                >::new(move |_, args| {
                    if let Some(args) = args.as_ref() {
                        if let Ok(link) = wrap(args.Socket()?) {
                            on_incoming(link);
                        }
                    }
                    Ok(())
                }),
            )?;
            listener.BindServiceNameWithProtectionLevelAsync(&id.AsString()?, PROTECTION)?.get()?;
            provider.StartAdvertisingWithRadioDiscoverability(&listener, true)?;
            Ok(Server { provider, listener })
        })
        .await
        .map_err(|e| e.message())?
        .map_err(|e| e.message())?;

        *self.server.lock().unwrap() = Some(server);
        Ok(())
    }

    pub async fn stop_server(&self) {
        if let Some(s) = self.server.lock().unwrap().take() {
            let _ = s.provider.StopAdvertising();
            let _ = s.listener.Close();
        }
    }

    pub async fn scan(&self, on_device: OnDevice) {
        let on_device = on_device.clone();
        let _ = blocking(move || -> windows::core::Result<()> {
            let mut seen: HashSet<u64> = HashSet::new();

            // Paired devices first (instant), then a look at what is nearby now.
            for paired in [true, false] {
                let sel = BluetoothDevice::GetDeviceSelectorFromPairingState(paired)?;
                let list = DeviceInformation::FindAllAsyncAqsFilter(&sel)?.get()?;

                for i in 0..list.Size()? {
                    let Ok(info) = list.GetAt(i) else { continue };
                    let Ok(dev) = BluetoothDevice::FromIdAsync(&info.Id()?)
                        .and_then(|op| op.get())
                    else {
                        continue;
                    };
                    let Ok(addr) = dev.BluetoothAddress() else { continue };
                    if !seen.insert(addr) {
                        continue;
                    }
                    if has_service(&dev).unwrap_or(false) {
                        let name = dev.Name().map(|n| n.to_string()).unwrap_or_default();
                        on_device(name, fmt_addr(addr));
                    }
                }
            }
            Ok(())
        })
        .await;
    }

    pub async fn make_discoverable(&self) -> Result<(), String> {
        std::process::Command::new("cmd")
            .args(["/C", "start", "ms-settings:bluetooth"])
            .spawn()
            .map(drop)
            .map_err(|e| e.to_string())
    }

    pub async fn dial(&self, address: &str) -> Result<BoxLink, String> {
        let addr = parse_addr(address).ok_or("bad address")?;
        blocking(move || -> windows::core::Result<BoxLink> {
            let dev = BluetoothDevice::FromBluetoothAddressAsync(addr)?.get()?;
            let res = dev
                .GetRfcommServicesForIdWithCacheModeAsync(&service_id()?, BluetoothCacheMode::Uncached)?
                .get()?;
            let services = res.Services()?;
            if services.Size()? == 0 {
                // HRESULT 0x80070490 (ERROR_NOT_FOUND)
                return Err(windows::core::Error::from(windows::core::HRESULT(
                    0x8007_0490u32 as i32,
                )));
            }
            let svc = services.GetAt(0)?;
            let socket = StreamSocket::new()?;
            socket
                .ConnectWithProtectionLevelAsync(
                    &svc.ConnectionHostName()?,
                    &svc.ConnectionServiceName()?,
                    PROTECTION,
                )?
                .get()?;
            wrap(socket)
        })
        .await
        .map_err(|e| e.message())?
        .map_err(|e| e.message())
    }

    pub async fn name_of(&self, address: &str) -> Option<String> {
        let addr = parse_addr(address)?;
        blocking(move || {
            BluetoothDevice::FromBluetoothAddressAsync(addr)
                .and_then(|op| op.get())
                .and_then(|d| d.Name())
                .map(|n: HSTRING| n.to_string())
        })
        .await
        .ok()
    }
}7