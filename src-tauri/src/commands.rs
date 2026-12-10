use crate::{net, protocol::*, secure, state::*};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use cheslan_core::{eco, game::{Game, Outcome}, review, types::*};
use rand::Rng;
use serde::{Deserialize, Serialize};
use std::{
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{atomic::Ordering, Arc},
};
use tauri::{Manager, State};

type Sh<'a> = State<'a, Arc<Shared>>;

// smol helpers

fn game_port(sh: &Shared) -> u16 {
    sh.game_port.load(Ordering::SeqCst)
}

fn parse_color(s: &str) -> Option<Color> {
    match s {
        "white" => Some(Color::White),
        "black" => Some(Color::Black),
        _ => None,
    }
}

fn pick_challenger_color(pref: &str) -> Color {
    parse_color(pref).unwrap_or_else(|| if rand::thread_rng().gen::<bool>() { Color::White } else { Color::Black })
}

/// "192.168.1.20" or "192.168.1.20:47475" = socket address (default game port)
fn parse_peer_addr(addr: &str) -> Result<SocketAddr, String> {
    let addr = addr.trim();
    if let Ok(sa) = addr.parse::<SocketAddr>() {
        Ok(sa)
    } else if let Ok(ip) = addr.parse::<IpAddr>() {
        Ok(SocketAddr::new(ip, GAME_PORT))
    } else {
        Err("Enter an IPv4 address such as 192.168.1.20 (optionally :port).".into())
    }
}

fn local_ipv4s() -> Vec<Ipv4Addr> {
    let mut v: Vec<Ipv4Addr> = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| match i.ip() {
            IpAddr::V4(a) if !a.is_loopback() && !a.is_link_local() && !a.is_unspecified() => Some(a),
            _ => None,
        })
        .collect();
    v.sort_by_key(|a| !a.is_private());
    v.dedup();
    v
}

fn clear_requests(s: &mut Session) {
    s.draw_in = false;
    s.draw_out = false;
    s.save_in = false;
    s.save_out = false;
}

fn finish_saved(s: &mut Session) {
    s.finish(GameEnd { kind: EndKind::Saved, winner: None });
}

fn pgn_result(end: Option<GameEnd>) -> &'static str {
    match end {
        Some(e) if e.kind == EndKind::Saved => "*",
        Some(GameEnd { winner: Some(Color::White), .. }) => "1-0",
        Some(GameEnd { winner: Some(Color::Black), .. }) => "0-1",
        Some(_) => "1/2-1/2",
        None => "*",
    }
}

fn final_state(outcome: Outcome) -> &'static str {
    match outcome {
        Outcome::Checkmate { .. } => "mate",
        Outcome::Stalemate | Outcome::DrawFiftyMove | Outcome::DrawThreefold | Outcome::DrawInsufficient => "draw",
        Outcome::Ongoing => "none",
    }
}

fn replay_end(kind: Option<&str>, winner: Option<Color>) -> Option<GameEnd> {
    match kind {
        Some("resigned") => Some(GameEnd { kind: EndKind::Resigned, winner }),
        Some("timeout") => Some(GameEnd { kind: EndKind::Timeout, winner }),
        Some("draw_agreed") => Some(GameEnd { kind: EndKind::DrawAgreed, winner: None }),
        Some("abandoned") => Some(GameEnd { kind: EndKind::Abandoned, winner }),
        _ => None,
    }
}

// DTOs

#[derive(Serialize)]
pub struct ProfileDto {
    pub id: String,
    pub name: String,
    pub os: String,
    pub avatar: Option<String>,
    pub proto: u32,
}

#[derive(Deserialize)]
pub struct GameSettings {
    // 0 = no timer
    pub initial_ms: u64,
    pub bonus_ms: u64,
    // "white" / "black" / "random" (the guest's color)
    pub color: String,
    // optional PGN to start the game from
    #[serde(default)]
    pub pgn: Option<String>,
}

impl GameSettings {
    fn parse(self) -> Result<(TimeControl, String, Option<String>), String> {
        let tc = TimeControl { initial_ms: self.initial_ms, bonus_ms: self.bonus_ms };
        tc.validate()?;
        if !valid_color_pref(&self.color) {
            return Err("Bad colour choice.".into());
        }
        let pgn = match self.pgn.as_deref().map(str::trim) {
            Some(t) if !t.is_empty() => {
                let g = Game::from_pgn(t)?;
                if g.outcome() != Outcome::Ongoing {
                    return Err("That PGN is already a finished game.".into());
                }
                Some(t.to_string())
            }
            _ => None,
        };
        Ok((tc, self.color, pgn))
    }
}

#[derive(Serialize)]
pub struct SettingsDto {
    pub initial_ms: u64,
    pub bonus_ms: u64,
    pub color: String,
}

#[derive(Serialize)]
pub struct PhaseDto {
    pub phase: &'static str,
    pub peer: Option<PlayerDto>,
    pub settings: Option<SettingsDto>,
}

#[derive(Serialize)]
pub struct ReviewPly {
    pub mover: &'static str,
    pub san: String,
    pub uci: String,
    pub fen_before: String,
    pub fen_after: String,
    // "none" | "mate" (mover delivered mate) | "draw"
    pub after_state: &'static str,
    pub sac_cp: i32,
    pub book: bool,
    // number of legal moves before this ply (1 = forced move)
    pub legal_count: usize,
}

#[tauri::command]
pub fn get_profile(sh: Sh<'_>) -> Option<ProfileDto> {
    let g = sh.inner.lock().unwrap();
    g.profile.as_ref().map(|p| ProfileDto { id: sh.my_id.clone(), name: p.name.clone(), os: my_os(), avatar: p.avatar_data_url.clone(), proto: PROTO_VERSION })
}

#[tauri::command]
pub fn save_profile(sh: Sh<'_>, name: String, avatar_png: Option<String>, avatar_thumb: Option<String>) -> Result<ProfileDto, String> {
    let name = {
        let n = clean_name(&name);
        if n.is_empty() { format!("user{}", random_alnum(8)) } else { n }
    };
    let mut g = sh.inner.lock().unwrap();
    let dir = g.data_dir.clone();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut prof = g.profile.clone().unwrap_or(Profile { name: name.clone(), avatar_data_url: None, thumb_b64: None, avatar_hash: String::new() });
    prof.name = name.clone();
    if let (Some(png_b64), Some(thumb_b64)) = (avatar_png, avatar_thumb) {
        let png = B64.decode(png_b64.trim()).map_err(|_| "bad image data")?;
        let thumb = B64.decode(thumb_b64.trim()).map_err(|_| "bad thumbnail data")?;
        if png.len() > 2_000_000 || png.len() < 8 || png[..4] != [0x89, b'P', b'N', b'G'] {
            return Err("Avatar must be a PNG under 2 MB.".into());
        }
        if thumb.len() > MAX_THUMB_BYTES || thumb.len() < 4 || thumb[..3] != [0xFF, 0xD8, 0xFF] {
            return Err("Thumbnail must be a JPEG under 64 KB.".into());
        }
        // Copy the cropped image into app-local storage (never reference the original path)
        std::fs::write(dir.join("avatar.png"), &png).map_err(|e| e.to_string())?;
        std::fs::write(dir.join("avatar_thumb.jpg"), &thumb).map_err(|e| e.to_string())?;
        prof.avatar_data_url = Some(format!("data:image/png;base64,{}", B64.encode(&png)));
        prof.avatar_hash = hash_bytes(&thumb);
        prof.thumb_b64 = Some(B64.encode(&thumb));
    }
    std::fs::write(dir.join("profile.json"), serde_json::json!({ "name": name }).to_string()).map_err(|e| e.to_string())?;
    let dto = ProfileDto { id: sh.my_id.clone(), name, os: my_os(), avatar: prof.avatar_data_url.clone(), proto: PROTO_VERSION };
    g.profile = Some(prof);
    Ok(dto)
}

#[tauri::command]
pub fn list_peers(sh: Sh<'_>) -> Vec<PlayerDto> {
    let g = sh.inner.lock().unwrap();
    let mut v: Vec<PlayerDto> = g.peers.values().map(|p| p.info.clone()).collect();
    v.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    v
}

#[tauri::command]
pub async fn challenge(sh: Sh<'_>, peer_id: String, settings: GameSettings, pin: Option<String>) -> Result<(), String> {
    let (tc, color, pgn) = settings.parse()?;
    net::challenge_peer(sh.inner().clone(), peer_id, tc, color, pgn, pin_key(pin)).await
}

#[tauri::command]
pub async fn spectate(sh: Sh<'_>, peer_id: String, pin: Option<String>) -> Result<(), String> {
    net::spectate_peer(sh.inner().clone(), peer_id, pin_key(pin)).await
}

#[tauri::command]
pub async fn challenge_ip(sh: Sh<'_>, addr: String, settings: GameSettings, pin: Option<String>) -> Result<(), String> {
    let (tc, color, pgn) = settings.parse()?;
    let sa = parse_peer_addr(&addr)?;
    net::challenge_addr(sh.inner().clone(), sa, tc, color, pgn, pin_key(pin)).await
}

fn pin_key(pin: Option<String>) -> Option<secure::RoomKey> {
    pin.filter(|p| !p.is_empty()).map(|p| secure::room_key(&p))
}

// set (or clear with None / "") the PIN that protects *our* room. off by default
#[tauri::command]
pub fn set_room_pin(sh: Sh<'_>, pin: Option<String>) -> Result<bool, String> {
    let rk = match pin.as_deref().filter(|p| !p.is_empty()) {
        Some(p) => {
            if !secure::valid_pin(p) {
                return Err(format!("The PIN needs {PIN_MIN}-{PIN_MAX} characters."));
            }
            Some(secure::room_key(p))
        }
        None => None,
    };
    sh.inner.lock().unwrap().room_key = rk;
    Ok(rk.is_some())
}

// The host asked for a PIN (event "pin-required"): answer on the same link
#[tauri::command]
pub fn submit_pin(sh: Sh<'_>, pin: String) -> Result<(), String> {
    let mut g = sh.inner.lock().unwrap();
    let inner = &mut *g;
    let crypto = inner.link.as_ref().map(|l| l.crypto.clone()).ok_or("The connection is gone. Try again.".to_string())?;
    let nonce = crypto.take_nonce().ok_or("Nothing is waiting for a PIN.".to_string())?;
    let rk = secure::room_key(&pin);
    inner.pending_room_key = Some(rk);
    net::answer_pin(inner, &crypto, &rk, &nonce);
    Ok(())
}

// port of the local game listener. The Android Bluetooth bridge forwards incoming RFCOMM links to it
#[tauri::command]
pub fn get_game_port(sh: Sh<'_>) -> u16 {
    game_port(&sh)
}

// desktop Bluetooth Mode (Windows + Linux, see btdesk/). Results come back as bt-event events
type Bt<'a> = State<'a, Arc<crate::btdesk::BtDesk>>;

#[tauri::command]
pub async fn bt_available(bt: Bt<'_>) -> Result<bool, ()> { Ok(bt.available().await) }

#[tauri::command]
pub async fn bt_prepare(bt: Bt<'_>) -> Result<bool, ()> { Ok(bt.prepare().await) }

#[tauri::command]
pub async fn bt_start_server(bt: Bt<'_>, sh: Sh<'_>) -> Result<(), String> {
    bt.start_server(game_port(&sh)).await
}

#[tauri::command]
pub async fn bt_stop_server(bt: Bt<'_>) -> Result<(), ()> { bt.stop_server().await; Ok(()) }

#[tauri::command]
pub async fn bt_scan(bt: Bt<'_>) -> Result<(), ()> { bt.scan().await; Ok(()) }

#[tauri::command]
pub fn bt_stop_scan(bt: Bt<'_>) { bt.stop_scan(); }

#[tauri::command]
pub async fn bt_make_discoverable(bt: Bt<'_>) -> Result<(), ()> { bt.make_discoverable().await; Ok(()) }

#[tauri::command]
pub async fn bt_connect(bt: Bt<'_>, address: String) -> Result<u16, ()> { Ok(bt.connect(address).await) }


/// Challenge somebody through the Android Bluetooth bridge: 127.0.0.1:<port> is piped to an RFCOMM socket by BtBridge.kt
/// `name` is the Bluetooth device name (only used for the "waiting..." dialog. the real profile arrives with accept)
#[tauri::command]
pub async fn challenge_bridge(sh: Sh<'_>, port: u16, name: String, settings: GameSettings, pin:Option<String>) -> Result<(), String> {
    let (tc, color, pgn) = settings.parse()?;
    if port == 0 {
        return Err("Bad Bluetooth bridge port.".into());
    }
    let sa = SocketAddr::from(([127, 0, 0, 1], port));
    net::challenge_addr_named(sh.inner().clone(), sa, peer_name(&name), "Bluetooth".into(), tc, color, pgn, pin_key(pin)).await
}

#[tauri::command]
pub fn respond_challenge(sh: Sh<'_>, accept: bool) -> Result<(), String> {
    {
        let mut g = sh.inner.lock().unwrap();
        let inner = &mut *g;
        let Phase::Incoming(opp) = inner.phase.clone() else { return Err("No pending challenge.".into()) };
        if accept {
            let (tc, pref) = inner.pending.take().unwrap_or((TimeControl::default(), "random".into()));
            let challenger = pick_challenger_color(&pref);
            let me = sh.me_dto(inner);
            let wire = sh.wire_profile(inner);
            let sid = random_alnum(16);
            let mut sess = Session::new(me, opp, challenger.opp(), 1, tc, sid.clone(), false);
            sess.peer_caps = inner.pending_caps;
            sess.via = inner.pending_via;
            let secure_link = inner.link.as_ref().map(|l| l.crypto.is_secure()).unwrap_or(false);
            sess.room_key = if secure_link { inner.pending_room_key } else { None };
            inner.pending_room_key = None;
            if let Some(pgn) = inner.pending_pgn.take() {
                if let Ok(game) = Game::from_pgn(&pgn) {
                    sess.with_game(game);
                }
            }
            inner.session = Some(sess);
            inner.phase = Phase::Playing;
            send(inner, Msg::Accept { your_color: challenger, profile: wire, tc, sid, caps: CAP_SAVE });
        } else {
            send(inner, Msg::Decline);
            inner.link = None;
            inner.pending_pgn = None;
            inner.pending_room_key = None;
            inner.phase = Phase::Idle;
        }
    }
    sh.emit_state();
    Ok(())
}

#[tauri::command]
pub fn cancel_challenge(sh: Sh<'_>) {
    {
        let mut g = sh.inner.lock().unwrap();
        let inner = &mut *g;
        if inner.phase.tag() == "outgoing" {
            send(inner, Msg::Leave);
            inner.link = None;
            inner.phase = Phase::Idle;
        }
    }
    sh.emit_state();
}

#[tauri::command]
pub fn get_phase(sh: Sh<'_>) -> PhaseDto {
    let g = sh.inner.lock().unwrap();
    let peer = match &g.phase {
        Phase::Outgoing(p) | Phase::Incoming(p) => Some(p.clone()),
        _ => None,
    };
    let settings = g.pending.as_ref().map(|(tc, c)| SettingsDto { initial_ms: tc.initial_ms, bonus_ms: tc.bonus_ms, color: c.clone() });
    PhaseDto { phase: g.phase.tag(), peer, settings }
}

#[tauri::command]
pub fn get_session(sh: Sh<'_>) -> Option<SessionDto> {
    sh.inner.lock().unwrap().session.as_ref().map(|s| s.dto())
}

#[tauri::command]
pub fn make_move(sh: Sh<'_>, uci: String) -> Result<SessionDto, String> {
    let mut g = sh.inner.lock().unwrap();
    let inner = &mut *g;
    let s = inner.session.as_mut().ok_or("No game in progress.".to_string())?;
    if s.spectator {
        return Err("Spectators can't move.".into());
    }
    if !s.connected {
        return Err("Opponent is disconnected.".into());
    }
    if s.end().is_some() {
        return Err("The game is over.".into());
    }
    let mover = if s.mode == Mode::Local { s.game.pos.side } else { s.my_color };
    if s.game.pos.side != mover {
        return Err("It's not your turn.".into());
    }
    let m = Move::parse_uci(&uci).ok_or("Malformed move.".to_string())?;
    let ply_before = s.game.moves.len();
    s.game.play(m)?;
    clear_requests(s);
    s.after_move(mover, ply_before, None);
    let clock_ms = s.my_clock_report();
    let dto = s.dto();
    send(inner, Msg::Move { uci, ply: ply_before as u32, clock_ms });
    push_spec_sync(inner);
    Ok(dto)
}

fn with_live_session<F: FnOnce(&mut Session, &Inner) -> Option<Msg>>(sh: &Arc<Shared>, f: F) -> Result<(), String> {
    {
        let mut g = sh.inner.lock().unwrap();
        let inner = &mut *g;
        if inner.session.as_ref().map(|s| s.spectator).unwrap_or(false) {
            return Err("Spectators can't do that.".into());
        }
        let mut s = inner.session.take().ok_or("No game in progress.".to_string())?;
        let msg = f(&mut s, inner);
        inner.session = Some(s);
        if let Some(m) = msg {
            send(inner, m);
        }
    }
    sh.emit_state();
    Ok(())
}

#[tauri::command]
pub fn resign(sh: Sh<'_>) -> Result<(), String> {
    with_live_session(sh.inner(), |s, _| {
        if s.end().is_some() || !s.connected {
            return None;
        }
        let loser = if s.mode == Mode::Local { s.game.pos.side } else { s.my_color };
        s.finish(GameEnd { kind: EndKind::Resigned, winner: Some(loser.opp()) });
        Some(Msg::Resign)
    })
}

#[tauri::command]
pub fn offer_draw(sh: Sh<'_>) -> Result<(), String> {
    with_live_session(sh.inner(), |s, _| {
        if s.end().is_some() || !s.connected || s.draw_out {
            return None;
        }
        if s.mode == Mode::Local {
            // both players hold the same device: shaking hands is instant
            s.finish(GameEnd { kind: EndKind::DrawAgreed, winner: None });
            return None;
        }
        s.draw_out = true;
        Some(Msg::DrawOffer)
    })
}

#[tauri::command]
pub fn bot_draw_response(sh: Sh<'_>, accept: bool) -> Result<(), String> {
    with_live_session(sh.inner(), |s, _| {
        if s.mode != Mode::Bot || !s.draw_out || s.end().is_some() {
            return None;
        }
        s.draw_out = false;
        if accept {
            s.finish(GameEnd { kind: EndKind::DrawAgreed, winner: None });
        }
        None
    })
}

#[tauri::command]
pub fn claim_win(sh: Sh<'_>) -> Result<(), String> {
    with_live_session(sh.inner(), |s, _| {
        if !s.can_claim() {
            return None;
        }
        s.finish(GameEnd { kind: EndKind::Abandoned, winner: Some(s.my_color) });
        // later resume attempts from that side are refused
        s.opp_left = true;
        None
    })
}

#[tauri::command]
pub fn respond_draw(sh: Sh<'_>, accept: bool) -> Result<(), String> {
    with_live_session(sh.inner(), |s, _| {
        if !s.draw_in || s.end().is_some() {
            return None;
        }
        s.draw_in = false;
        if accept {
            s.finish(GameEnd { kind: EndKind::DrawAgreed, winner: None });
            Some(Msg::DrawAccept)
        } else {
            Some(Msg::DrawDecline)
        }
    })
}

#[tauri::command]
pub fn request_save(sh: Sh<'_>) -> Result<(), String> {
    with_live_session(sh.inner(), |s, _| {
        if s.mode != Mode::Online || s.end().is_some() || !s.connected || s.save_out || s.game.moves.is_empty() || s.peer_caps & CAP_SAVE == 0 {
            return None;
        }
        if s.save_in {
            // both sides asked at once: that's an agreement
            s.save_in = false;
            finish_saved(s);
            return Some(Msg::SaveAccept);
        }
        s.save_out = true;
        Some(Msg::SaveReq)
    })
}

#[tauri::command]
pub fn respond_save(sh: Sh<'_>, accept: bool) -> Result<(), String> {
    with_live_session(sh.inner(), |s, _| {
        if !s.save_in || s.end().is_some() {
            return None;
        }
        s.save_in = false;
        if accept {
            finish_saved(s);
            Some(Msg::SaveAccept)
        } else {
            Some(Msg::SaveDecline)
        }
    })
}

#[tauri::command]
pub fn get_local_ips(sh: Sh<'_>) -> Vec<String> {
    let port = game_port(&sh);
    local_ipv4s()
        .into_iter()
        .take(3)
        .map(|a| if port == GAME_PORT { a.to_string() } else { format!("{a}:{port}") })
        .collect()
}

// open a finished game from the local history as a read-only replay
#[tauri::command]
pub fn open_replay(sh: Sh<'_>, pgn: String, my_color: String, opp_name: String, opp_os: String, via: String, end_kind: Option<String>, end_winner: Option<String>) -> Result<(), String> {
    let game = Game::from_pgn(&pgn)?;
    let my = parse_color(&my_color).ok_or("Bad colour.".to_string())?;
    let forced = replay_end(end_kind.as_deref(), end_winner.as_deref().and_then(parse_color));
    let via: &'static str = if via == "bluetooth" { "bluetooth" } else { "lan" };
    {
        let mut g = sh.inner.lock().unwrap();
        let inner = &mut *g;
        if !matches!(inner.phase, Phase::Idle) {
            return Err("Finish or cancel the current challenge first.".into());
        }
        let me = sh.me_dto(inner);
        let opp = PlayerDto { id: String::new(), name: peer_name(&opp_name), os: clean_os(&opp_os), avatar: None, in_game: false, proto: PROTO_VERSION, locked: false };
        inner.session = Some(Session::new_replay(me, opp, my, game, forced, via));
        inner.phase = Phase::Replay;
    }
    sh.emit_state();
    Ok(())
}

#[tauri::command]
pub fn send_chat(sh: Sh<'_>, text: String) -> Result<String, String> {
    let t = clean_text(&text, MAX_CHAT_CHARS);
    if t.is_empty() {
        return Err("Empty message.".into());
    }
    let g = sh.inner.lock().unwrap();
    let session = g.session.as_ref();
    if session.is_some_and(|s| s.replay) {
        return Err("Chat isn't available in a replay.".into());
    }
    if session.is_some_and(|s| s.mode != Mode::Online) {
        return Err("There's nobody to chat with here.".into());
    }
    if session.is_some_and(|s| s.spectator && s.chat_locked) {
        return Err("The host locked your chat.".into());
    }
    if !session.is_some_and(|s| s.connected) {
        return Err("Opponent is disconnected.".into());
    }
    if session.is_some_and(|s| s.spectator) {
        // spectators talk to the host, who relays to everyone
        send(&g, Msg::GroupChat { from: String::new(), text: t.clone() });
    } else {
        send(&g, Msg::Chat { text: t.clone() });
        let from = session.map(|s| s.me.name.clone()).unwrap_or_default();
        fan_out(&g, &Msg::GroupChat { from, text: t.clone() }, None);
    }
    Ok(t)
}

#[tauri::command]
pub fn request_rematch(sh: Sh<'_>) -> Result<(), String> {
    with_live_session(sh.inner(), |s, _| {
        if s.end().is_none() || !s.connected || s.rematch_out {
            return None;
        }
        if s.mode == Mode::Bot {
            s.restart_swapped();
            return None;
        }
        if s.mode == Mode::Local {
            s.restart_same();
            return None;
        }
        if s.rematch_in {
            s.restart_swapped();
            return Some(Msg::RematchAccept);
        }
        s.rematch_out = true;
        Some(Msg::RematchReq)
    })
}

#[tauri::command]
pub fn respond_rematch(sh: Sh<'_>, accept: bool) -> Result<(), String> {
    with_live_session(sh.inner(), |s, _| {
        if !s.rematch_in || !s.connected {
            return None;
        }
        if accept {
            s.restart_swapped();
            Some(Msg::RematchAccept)
        } else {
            s.rematch_in = false;
            Some(Msg::RematchDecline)
        }
    })
}

#[tauri::command]
pub fn leave_game(sh: Sh<'_>) {
    {
        let mut g = sh.inner.lock().unwrap();
        let inner = &mut *g;
        send(inner, Msg::Leave);
        for sp in &inner.spectators {
            let _ = sp.tx.send(Msg::Leave);
        }
        inner.spectators.clear();
        inner.link = None;
        inner.session = None;
        inner.pending = None;
        inner.pending_pgn = None;
        inner.pending_room_key = None;
        inner.peer_addr = None;
        inner.phase = Phase::Idle;
    }
    sh.emit_state();
}

#[tauri::command]
pub fn get_pgn(sh: Sh<'_>) -> Result<String, String> {
    let g = sh.inner.lock().unwrap();
    let s = g.session.as_ref().ok_or("No game.".to_string())?;
    let (w, b) = if s.my_color == Color::White { (&s.me.name, &s.opp.name) } else { (&s.opp.name, &s.me.name) };
    let result = pgn_result(s.end());
    Ok(s.game.pgn(w, b, result))
}

#[tauri::command]
pub fn get_review_input(sh: Sh<'_>) -> Result<Vec<ReviewPly>, String> {
    let g = sh.inner.lock().unwrap();
    let s = g.session.as_ref().ok_or("No game.".to_string())?;
    let game = &s.game;
    let last_state = final_state(game.outcome());
    let n = game.moves.len();
    Ok(game
        .moves
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let fen_after = if i + 1 < n { game.moves[i + 1].fen_before.clone() } else { game.pos.to_fen() };
            ReviewPly {
                mover: r.mover.name(),
                san: r.san.clone(),
                uci: r.mv.uci(),
                sac_cp: review::sacrifice_cp(&r.fen_before, &r.mv.uci()),
                fen_before: r.fen_before.clone(),
                fen_after,
                after_state: if i + 1 == n { last_state } else { "none" },
                book: eco::contains(&game.keys()[i + 1]),
                legal_count: review::legal_count(&r.fen_before),
            }
        })
        .collect())
}

// spectator moderation
#[tauri::command]
pub fn kick_spectator(sh: Sh<'_>, id: u64) -> Result<(), String> {
    {
        let mut g = sh.inner.lock().unwrap();
        let inner = &mut *g;
        let idx = inner.spectators.iter().position(|sp| sp.id == id).ok_or("That spectator already left.".to_string())?;
        let sp = inner.spectators.remove(idx);
        let _ = sp.tx.send(Msg::Kicked);
        sync_spec_lists(inner);
    }
    sh.emit_state();
    Ok(())
}

/// Mute / unmute one spectator's chat.
#[tauri::command]
pub fn lock_spectator_chat(sh: Sh<'_>, id: u64, locked: bool) -> Result<(), String> {
    {
        let mut g = sh.inner.lock().unwrap();
        let inner = &mut *g;
        let sp = inner.spectators.iter_mut().find(|sp| sp.id == id).ok_or("That spectator already left.".to_string())?;
        sp.locked = locked;
        let _ = sp.tx.send(Msg::ChatLocked { locked });
        sync_spec_lists(inner);
    }
    sh.emit_state();
    Ok(())
}

// play alone (same device / Stockfish)

const BOT_LEVELS: [(&str, &str); 6] = [
    ("easy", "Easy"),
    ("normal", "Normal"),
    ("hard", "Hard"),
    ("harder", "Harder"),
    ("insane", "Insane"),
    ("demon", "Demon"),
];

fn solo_player(id: &str, name: &str, os: &str) -> PlayerDto {
    PlayerDto { id: id.into(), name: name.into(), os: os.into(), avatar: None, in_game: false, proto: PROTO_VERSION, locked: false }
}

#[tauri::command]
pub fn start_solo(sh: Sh<'_>, mode: String, level: Option<String>, settings: GameSettings) -> Result<(), String> {
    let (tc, color, pgn) = settings.parse()?;
    {
        let mut g = sh.inner.lock().unwrap();
        let inner = &mut *g;
        if !matches!(inner.phase, Phase::Idle) {
            return Err("You're already in a game.".into());
        }
        if inner.profile.is_none() {
            return Err("Save your profile first.".into());
        }
        let mut me = sh.me_dto(inner);
        let mut sess = match mode.as_str() {
            "local" => {
                me.name = "Player 1".into();
                Session::new_solo(Mode::Local, me, solo_player("local", "Player 2", "Local"), Color::White, tc, None)
            }
            "bot" => {
                let level = level.unwrap_or_else(|| "normal".into());
                let label = BOT_LEVELS.iter().find(|(k, _)| *k == level).map(|(_, l)| *l).ok_or("Unknown difficulty.".to_string())?;
                let mine = pick_challenger_color(&color);
                Session::new_solo(Mode::Bot, me, solo_player("bot", &format!("Stockfish ({label})"), "Bot"), mine, tc, Some(level))
            }
            _ => return Err("Unknown mode.".into()),
        };
        if let Some(pgn) = pgn {
            if let Ok(game) = Game::from_pgn(&pgn) {
                sess.with_game(game);
            }
        }
        inner.link = None;
        inner.session = Some(sess);
        inner.phase = Phase::Playing;
    }
    sh.emit_state();
    Ok(())
}

// play the bot's move (chosen by the UI's engine)
#[tauri::command]
pub fn bot_move(sh: Sh<'_>, uci: String) -> Result<SessionDto, String> {
    let dto = {
        let mut g = sh.inner.lock().unwrap();
        let s = g.session.as_mut().ok_or("No game in progress.".to_string())?;
        if s.mode != Mode::Bot {
            return Err("Not a bot game.".into());
        }
        if s.end().is_some() {
            return Err("The game is over.".into());
        }
        let bot = s.my_color.opp();
        if s.game.pos.side != bot {
            return Err("It's not the bot's turn.".into());
        }
        let m = Move::parse_uci(&uci).ok_or("Malformed move.".to_string())?;
        let ply_before = s.game.moves.len();
        s.game.play(m)?;
        clear_requests(s);
        s.after_move(bot, ply_before, None);
        s.dto()
    };
    sh.emit_state();
    Ok(dto)
}

// save .pgn
#[tauri::command]
pub fn save_pgn_file(app: tauri::AppHandle, filename: String, contents: String) -> Result<String, String> {
    if contents.len() > 8_000_000 {
        return Err("That file is too big.".into());
    }
    let dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().document_dir())
        .or_else(|_| app.path().app_local_data_dir())
        .map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut stem: String = filename
        .trim_end_matches(".pgn")
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .take(80)
        .collect();
    if stem.is_empty() {
        stem = "cheslan-game".into();
    }
    let mut path = dir.join(format!("{stem}.pgn"));
    let mut n = 1;
    while path.exists() && n < 1000 {
        path = dir.join(format!("{stem}-{n}.pgn"));
        n += 1;
    }
    std::fs::write(&path, contents).map_err(|e| e.to_string())?;
    Ok(path.display().to_string())
}