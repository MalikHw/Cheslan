const T = window.__TAURI__;
const getBT = () => window.CheslanBt || null;
const invoke = (cmd, args) => T.core.invoke(cmd, args);

export const api = {
    getProfile: () => invoke('get_profile'),
    saveProfile: (name, avatarPng, avatarThumb) => invoke('save_profile', { name, avatarPng, avatarThumb }),
    listPeers: () => invoke('list_peers'),
    challenge: (peerId, settings) => invoke('challenge', { peerId, settings }),
    spectate: (peerId) => invoke('spectate', { peerId }),
    challengeIp: (addr, settings) => invoke('challenge_ip', { addr, settings }),
    respondChallenge: (accept) => invoke('respond_challenge', { accept }),
    cancelChallenge: () => invoke('cancel_challenge'),
    getPhase: () => invoke('get_phase'),
    getSession: () => invoke('get_session'),
    makeMove: (uci) => invoke('make_move', { uci }),
    resign: () => invoke('resign'),
    offerDraw: () => invoke('offer_draw'),
    respondDraw: (accept) => invoke('respond_draw', { accept }),
    sendChat: (text) => invoke('send_chat', { text }),
    requestSave: () => invoke('request_save'),
    respondSave: (accept) => invoke('respond_save', { accept }),
    getLocalIps: () => invoke('get_local_ips'),
    openReplay: (e) => invoke('open_replay', { pgn: e.pgn, myColor: e.my_color, oppName: e.opp.name, oppOs: e.opp.os, via: e.via || 'lan', endKind: e.end ? e.end.kind : null, endWinner: e.end ? e.end.winner : null }),
    requestRematch: () => invoke('request_rematch'),
    respondRematch: (accept) => invoke('respond_rematch', { accept }),
    leaveGame: () => invoke('leave_game'),
    getPgn: () => invoke('get_pgn'),
    getReviewInput: () => invoke('get_review_input'),
    getGamePort: () => invoke('get_game_port'),
    challengeBridge: (port, name, settings) => invoke('challenge_bridge', { port, name, settings }),
    getAppInfo: () => invoke('get_app_info'),
    checkUpdate: () => invoke('check_update'),
    installUpdate: (releaseUrl) => invoke('install_update', { releaseUrl }),
};

export const listen = (ev, fn) => T.event.listen(ev, (e) => fn(e.payload));

const viaAndroid = () => !!getBT();
const cmd = (name, args) => invoke(name, args).catch(() => undefined);
T.event.listen('bt-event', (e) => { if (window.cheslanBtEvent) window.cheslanBtEvent(e.payload); });

export const bt = {
    // false on mac, or when the pc has no usable bluetooth adapter = the switch is hidden
    available: async () => {
        if (viaAndroid()) { try { return !!getBT().isSupported(); } catch { return false; } }
        return !!(await cmd('bt_available'));
    },
    // answer arrives as a permission event
    requestPermissions: async () => {
        if (viaAndroid()) { getBT().requestPermissions(); return; }
        const ok = !!(await cmd('bt_prepare'));
        if (window.cheslanBtEvent) window.cheslanBtEvent(JSON.stringify({ type: 'permission', granted: ok }));
    },
    startServer: async (port) => { if (viaAndroid()) getBT().startServer(port); else await cmd('bt_start_server'); },
    stopServer: async () => { if (viaAndroid()) getBT().stopServer(); else await cmd('bt_stop_server'); },
    scan: async () => { if (viaAndroid()) getBT().scan(); else await cmd('bt_scan'); },
    stopScan: async () => { if (viaAndroid()) getBT().stopScan(); else await cmd('bt_stop_scan'); },
    makeDiscoverable: async () => { if (viaAndroid()) getBT().makeDiscoverable(); else await cmd('bt_make_discoverable'); },
    connect: async (address) => (viaAndroid() ? getBT().connect(address) : ((await cmd('bt_connect', { address })) || 0)), // = local port to hand to challengeBridge (0 = failed)
};