const T = window.__TAURI__;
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

export const bt = {
    available: () => { try { return !!BT && !!BT.isSupported(); } catch { return false; } },
    requestPermissions: () => BT && BT.requestPermissions(),
    startServer: (port) => BT && BT.startServer(port),
    stopServer: () => BT && BT.stopServer(),
    scan: () => BT && BT.scan(),
    stopScan: () => BT && BT.stopScan(),
    makeDiscoverable: () => BT && BT.makeDiscoverable(),
    connect: (address) => (BT ? BT.connect(address) : 0), // -> local port to hand to challengeBridge (0 = failed)
};