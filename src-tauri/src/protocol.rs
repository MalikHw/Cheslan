use cheslan_core::types::Color;
use serde::{Deserialize, Serialize};

pub const PROTO_VERSION: u32 = 1;
pub const DISCOVERY_PORT: u16 = 47474;
pub const GAME_PORT: u16 = 47475;
pub const MAX_FRAME: usize = 256 * 1024;
pub const MAX_CHAT_CHARS: usize = 500;
pub const MAX_NAME_CHARS: usize = 24;
pub const MAX_THUMB_BYTES: usize = 64 * 1024;
pub const RECONNECT_POLLS: u8 = 10;
pub const CAP_SAVE: u32 = 1;
// secs an opponent may stay disconnected before the other side can claim the win
pub const CLAIM_GRACE_SECS: u64 = 30;
// max PIN length (min is 4)
pub const PIN_MIN: usize = 4;
pub const PIN_MAX: usize = 16;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct TimeControl {
    pub initial_ms: u64,
    pub bonus_ms: u64,
}

impl TimeControl {
    pub fn enabled(&self) -> bool {
        self.initial_ms > 0
    }
    pub fn validate(&self) -> Result<(), String> {
        if self.initial_ms != 0 && !(60_000..=7_200_000).contains(&self.initial_ms) {
            return Err("Initial time must be between 1 and 120 minutes.".into());
        }
        if self.bonus_ms > 60_000 {
            return Err("Bonus must be at most 60 seconds.".into());
        }
        Ok(())
    }
}

pub fn valid_color_pref(c: &str) -> bool {
    matches!(c, "white" | "black" | "random")
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Beacon {
    pub app: String,
    pub v: u32,
    pub id: String,
    pub name: String,
    pub os: String,
    pub port: u16,
    pub avatar_hash: String,
    #[serde(default)]
    pub in_game: bool,
    // room is protected by a PIN (secure.rs)
    #[serde(default)]
    pub pin: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct WireProfile {
    pub id: String,
    pub name: String,
    pub os: String,
    // base64 JPEG thumbnail (<= 64kb)
    pub avatar: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum Msg {
    ProfileReq,
    Profile { profile: WireProfile },
    Challenge { profile: WireProfile, v: u32, tc: TimeControl, color: String, #[serde(default)] pgn: Option<String>, #[serde(default)] caps: u32 },
    Accept { your_color: Color, profile: WireProfile, tc: TimeControl, sid: String, #[serde(default)] caps: u32 },
    Decline,
    Busy,
    Move {
        uci: String,
        ply: u32,
        #[serde(default)]
        clock_ms: Option<i64>,
    },
    Timeout,
    Resume { sid: String, moves: Vec<String>, clock_ms: Option<i64> },
    ResumeOk { moves: Vec<String>, clock_ms: Option<i64> },
    Chat { text: String },
    DrawOffer,
    DrawAccept,
    DrawDecline,
    Resign,
    RematchReq,
    RematchAccept,
    RematchDecline,
    Ping,
    Leave,
    Spectate { profile: WireProfile, v: u32 },
    SpecWelcome { host: WireProfile, other: WireProfile, tc: TimeControl, #[serde(default)] start_fen: Option<String> },
    SpecSync { data: SpecSyncData },
    SpecJoined { name: String },
    GroupChat { from: String, text: String },
    // "Save for later" (only sent to peers that announced CAP_SAVE)
    SaveReq,
    SaveAccept,
    SaveDecline,
    // protocol version mismatch: sent instead of Busy so the other side can say why
    Version { v: u32 },
    // room PIN handshake (secure.rs). only ever sent to / by peers that use a PIN
    PinRequired { nonce: String },
    PinProof { nonce: String, proof: String },
    PinBad,
    // spectator moderation (host -> spectator) and the live spectator list
    Kicked,
    ChatLocked { locked: bool },
    SpecList { list: Vec<SpecEntry> },
    // messages from newer versions we don't know: ignored instead of killing the link
    #[serde(other)]
    Unknown,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SpecEntry {
    pub id: u64,
    pub name: String,
    pub locked: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SpecSyncData {
    pub moves: Vec<String>,
    pub host_color: Color,
    pub white_ms: i64,
    pub black_ms: i64,
    // whose clock is running. if any
    pub running: Option<Color>,
    pub forced_kind: Option<String>,
    pub forced_winner: Option<Color>,
    pub game_no: u32,
}