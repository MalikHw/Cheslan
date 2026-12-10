use chacha20poly1305::{aead::{Aead, KeyInit}, ChaCha20Poly1305, Key, Nonce};
use hmac::{Hmac, Mac};
use rand::Rng;
use sha2::Sha256;
use std::sync::{Arc, Mutex};

type HmacSha256 = Hmac<Sha256>;

pub type RoomKey = [u8; 32];

// high bit of the 4-byte frame length marks an encrypted frame.
pub const ENC_FLAG: u32 = 0x8000_0000;

const SALT: &[u8] = b"cheslan-room-pin-v1";
const ROUNDS: u32 = 60_000;

pub fn room_key(pin: &str) -> RoomKey {
    let mut out = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(pin.as_bytes(), SALT, ROUNDS, &mut out);
    out
}

pub fn valid_pin(pin: &str) -> bool {
    let n = pin.chars().count();
    (crate::protocol::PIN_MIN..=crate::protocol::PIN_MAX).contains(&n) && pin.chars().all(|c| !c.is_control())
}

pub fn new_nonce() -> String {
    let b: [u8; 16] = rand::thread_rng().gen();
    hex(&b)
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn mac(rk: &RoomKey, label: &str, ns: &str, nc: &str) -> HmacSha256 {
    let mut m = <HmacSha256 as Mac>::new_from_slice(rk).expect("hmac accepts any key length");
    m.update(label.as_bytes());
    m.update(b"|");
    m.update(ns.as_bytes());
    m.update(b"|");
    m.update(nc.as_bytes());
    m
}

pub fn proof(rk: &RoomKey, ns: &str, nc: &str) -> String {
    hex(&mac(rk, "proof", ns, nc).finalize().into_bytes())
}

pub fn proof_ok(rk: &RoomKey, ns: &str, nc: &str, given: &str) -> bool {
    // constant time compare through the Mac API
    let Some(raw) = unhex(given) else { return false };
    mac(rk, "proof", ns, nc).verify_slice(&raw).is_ok()
}

pub fn session_key(rk: &RoomKey, ns: &str, nc: &str) -> [u8; 32] {
    let mut out = [0u8; 32];
    out.copy_from_slice(&mac(rk, "key", ns, nc).finalize().into_bytes());
    out
}

fn unhex(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 || s.len() > 128 || !s.is_ascii() {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}

struct State {
    key: Option<[u8; 32]>,
    tx_on: bool,
    rx_required: bool,
    tx_ctr: u64,
    rx_ctr: u64,
    nonce: Option<String>,
}

// perconnection crypto state shared by the reader and the writer task
// `role` is 0 for the side that dialled and 1 for the side that accepted (keeps nonces apart)
pub struct Crypto {
    role: u8,
    st: Mutex<State>,
}

impl Crypto {
    pub fn new(role: u8) -> Arc<Crypto> {
        Arc::new(Crypto { role, st: Mutex::new(State { key: None, tx_on: false, rx_required: false, tx_ctr: 0, rx_ctr: 0, nonce: None }) })
    }

    pub fn is_secure(&self) -> bool {
        self.st.lock().unwrap().key.is_some()
    }

    pub fn set_nonce(&self, n: String) {
        self.st.lock().unwrap().nonce = Some(n);
    }
    pub fn take_nonce(&self) -> Option<String> {
        self.st.lock().unwrap().nonce.take()
    }

    pub fn install_key(&self, key: [u8; 32]) {
        let mut s = self.st.lock().unwrap();
        s.key = Some(key);
        s.rx_required = true;
    }
    pub fn enable_tx(&self) {
        self.st.lock().unwrap().tx_on = true;
    }
    pub fn secure_now(&self, key: [u8; 32]) {
        self.install_key(key);
        self.enable_tx();
    }

    fn nonce_for(role: u8, ctr: u64) -> [u8; 12] {
        let mut n = [0u8; 12];
        n[0] = role;
        n[4..].copy_from_slice(&ctr.to_be_bytes());
        n
    }

    pub fn seal(&self, plain: &[u8]) -> Option<Vec<u8>> {
        let mut s = self.st.lock().unwrap();
        if !s.tx_on {
            return None;
        }
        let key = s.key?;
        let n = Self::nonce_for(self.role, s.tx_ctr);
        s.tx_ctr += 1;
        ChaCha20Poly1305::new(Key::from_slice(&key)).encrypt(Nonce::from_slice(&n), plain).ok()
    }

    pub fn open(&self, ct: &[u8]) -> Result<Vec<u8>, ()> {
        let mut s = self.st.lock().unwrap();
        let key = s.key.ok_or(())?;
        let n = Self::nonce_for(1 - self.role, s.rx_ctr);
        let out = ChaCha20Poly1305::new(Key::from_slice(&key)).decrypt(Nonce::from_slice(&n), ct).map_err(|_| ())?;
        s.rx_ctr += 1;
        Ok(out)
    }

    pub fn plain_forbidden(&self) -> bool {
        self.st.lock().unwrap().rx_required
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proof_roundtrip() {
        let rk = room_key("1234");
        let p = proof(&rk, "aa", "bb");
        assert!(proof_ok(&rk, "aa", "bb", &p));
        assert!(!proof_ok(&room_key("1235"), "aa", "bb", &p));
        assert!(!proof_ok(&rk, "aa", "bc", &p));
    }

    #[test]
    fn frames_roundtrip() {
        let k = session_key(&room_key("pin!"), "ns", "nc");
        let host = Crypto::new(1);
        let guest = Crypto::new(0);
        host.secure_now(k);
        guest.install_key(k);
        guest.enable_tx();
        let ct = host.seal(b"hello").unwrap();
        assert_eq!(guest.open(&ct).unwrap(), b"hello");
        let ct2 = guest.seal(b"back").unwrap();
        assert_eq!(host.open(&ct2).unwrap(), b"back");
        // replayed frame fails (counter moved on)
        assert!(guest.open(&ct).is_err());
    }
}