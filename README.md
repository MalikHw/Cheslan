<div align="center">

<img src="assets/app-icon.svg" alt="icon" width="150" height="150">

# ChesLan

**Play chess. Just Chess. against friends on your local network. No accounts/servers/internet.**

</div>

---
## What is it
ChesLan is a LAN-based chess game. Open it on two devices on the same Wi-Fi/LAN, pick a player from the list, and play.
- Automatic discovery of other players on your network, or connect directly by IP
- Time controls (bullet, blitz, rapid, custom) or no timer
- Choose your color, or random
- Start from a PGN (handy to continue a game after a connection loss)
- Premoves, move history navigation
- In-game chat, draw offers and rematches
- Spectators can watch a live game (eg 3rd person on same Wifi)
- Game review with engine analysis(Bundles Stockfish 19 Lite) and move classifications
- Spectators can watch a live game (eg 3rd person on same Wifi)
- Spectator count (top right) with a list where the host can lock a spectator's chat or kick them
- Optional room PIN (Settings): off by default so anybody can challenge you. When set, challengers and spectators need it and the game is encrypted with a key derived from it. The PIN itself never goes over the network. (A short PIN keeps a stranger out" - MalikHw 2026)
- Play Alone: two players on one phone, or against stohfih (Easy, Normal, Hard, Harder, Insane, Demon) (yes do NOT ask why)
- Eval bar next to the board (turn on in Settings), saved with the game in your history
- Save games as `.pgn` (from the game menu, a replay, or Games History)
- Connection drops show a countdown, after which you can claim the win
- Sound effects + a mute button (bottom right)
- Runs on Windows, Linux, macOS(With Quarantine refinements) and Android

## How it is made
- **[Tauri 2](https://tauri.app/)** for the app shell and packaging (desktop + Android)
- **Rust** for the backend: networking (discovery + game protocol over TCP/UDP), game state and the chess rules
- **`cheslan-core`**, a standalone Rust crate made with it with the chess logic (move generation, SAN, PGN, ECO openings, review)
- **Vanilla HTML/CSS/JS** for the UI (no framework, no bundler)
- **[Stockfish](https://stockfishchess.org/) 19 (lite, WASM)** for the game review + Live rating

```
cheslan/
- crates/cheslan-core/   chess rules, SAN, ECO, review logic
- src-tauri/             Tauri app + networking (Rust)
- ui/                    frontend (HTML, CSS, JS, assets, Stockfish)
- android-assets/        Android files
- assets/app-icon.svg    source icon for all platforms
- .github/workflows/     CI builds
```

## Want to try it? (aka How to install)
Here are the latest releases for each platform:
<table>
  <thead>
    <tr>
      <th>OS</th>
      <th>Windows (Installer)</th>
      <th>Windows (MSI)</th>
      <th>Windows (Installer) ARM64</th>
      <th>Android</th>
      <th>Linux (rpm)</th>
      <th>Linux (rpm) ARM64</th>
      <th>Linux (deb)</th>
      <th>Linux (deb) ARM64</th>
      <th>Linux (AppImage)</th>
      <th>Linux (AppImage) ARM64</th>
      <th>MacOS</th>
    </tr>
  </thead>
  <tbody>
    <tr>
      <td>Build</td>
      <td><a href="https://github.com/MalikHw/Cheslan/releases/latest/download/ChesLan-x64-setup.exe">Download</a></td>
      <td><a href="https://github.com/MalikHw/Cheslan/releases/latest/download/ChesLan-x64.msi">Download</a></td>
      <td><a href="https://github.com/MalikHw/Cheslan/releases/latest/download/ChesLan-arm64-setup.exe">Download</a></td>
      <td><a href="https://malikhw.me/cheslan?=android">Download</a></td>
      <td><a href="https://github.com/MalikHw/Cheslan/releases/latest/download/ChesLan-x86_64.rpm">Download</a></td>
      <td><a href="https://github.com/MalikHw/Cheslan/releases/latest/download/ChesLan-aarch64.rpm">Download</a></td>
      <td><a href="https://github.com/MalikHw/Cheslan/releases/latest/download/ChesLan-amd64.deb">Download</a></td>
      <td><a href="https://github.com/MalikHw/Cheslan/releases/latest/download/ChesLan-arm64.deb">Download</a></td>
      <td><a href="https://github.com/MalikHw/Cheslan/releases/latest/download/ChesLan-amd64.AppImage">Download</a></td>
      <td><a href="https://github.com/MalikHw/Cheslan/releases/latest/download/ChesLan-aarch64.AppImage">Download</a></td>
      <td><a href="https://github.com/MalikHw/Cheslan/releases/latest/download/ChesLan-universal.dmg">Download</a></td>
    </tr>
  </tbody>
</table>
Download per your platform. then Run/follow the instructions.

## How to build + contribute
### Requirements
- [Node.js](https://nodejs.org/) 20+
- [Rust](https://rustup.rs/) toolchain (stable)
- Tauri's [platform dependencies](https://tauri.app/start/prerequisites/)
  - Linux: `libwebkit2gtk-4.1-dev`, `libxdo-dev`, `libssl-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`
  - macOS: Xcode Command Line Tools
  - Windows: WebView2 and the MSVC build tools
  - CI: Yes bro just use the CI in here just add to Secrets the `KEYSTORE_FILE`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`

### Desktop
```bash
npm ci
npm run icons # generate app icons from assets/app-icon.svg
npm run dev # run in development
npm run build # production build for your current OS
```

macOS universal build (Apple Silicon + Intel):

```bash
npm run mac:targets
npm run build:mac
```

> The macOS build is not notarized. On first launch, right-click the app and choose **Open**, or run `xattr -cr /Applications/ChesLan.app`.

### Android

Requirements: JDK 17, Android SDK + NDK (set `NDK_HOME`), and the Rust Android targets:

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
```

```bash
npm ci
npm run android:init # generates the Android project and applies android-assets/
npm run android:build # builds the APK + AAB
```

The files in `android-assets/` (manifest, `build.gradle.kts`, `MainActivity.kt`, splash theme) are copied over the generated project. Edit them there, NOT inside `src-tauri/gen/`

Release signing is optional. Set these environment variables to sign with your own keystore, otherwise the debug key is used:

`KEYSTORE_FILE`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`

In CI, add `KEYSTORE_BASE64` (the keystore, base64-encoded) plus the three secrets above to your repository secrets.

### Tests
```bash
npm test # runs the chess core tests
```

### Contributing
1. Fork the repo and create a branch
2. Make your change and run `npm test`
3. Open a pull request describing what and why

## Bug Reports + Ideas
Bug reports and ideas are welcome in issues or my [Discord server](https://discord.gg/G9bZ92eg2n)

## Credits

- **[MalikHw47](https://MalikHw.me)**: developer
- **Piece images**: [Vector Chess Pieces](https://rhosgfx.itch.io/vector-chess-pieces)
- **Move classification icons + Logo**: Kwaita (Aka my gf, She's good at drawing)
- **[Stockfish](https://stockfishchess.org/)**: chess engine used for game review
- **Sounds**: [lichess-org/lila](https://github.com/lichess-org/lila)

LICENSE: GPL-3.0

## Support

You could support me finanically! via https://malikhw.me/donate

## AI Contribution:
- NO code was directly contributed from a fucking agent/ai to this repo. Only used Deepseek Chat's app to ask about general Tauri advice, and thats it.