import { api } from './api.js';
import { h, btn, toast, showModal, closeModal, isOpen } from './ui.js';
import { $, st } from './state.js';

// updater
export const upd = { os: '', current: '', busy: false, dismissed: '' };

export function showUpdateModal(info) {
  const linux = info.os === 'linux';
  const m = showModal('update', () => [
    h('h2', { text: 'Update available' }),
    h('p', { class: 'sub', text: `ChesLan ${info.latest} is out (you have ${info.current}).` }),
    linux ? h('p', { class: 'muted', text: 'Update with your usual method, or grab it from the release page.' }) : null,
    h('div', { class: 'btn-grid' },
      btn('No', () => { upd.dismissed = info.latest; closeModal('update'); }),
      btn(linux ? 'Open release page' : 'Update', async () => {
        if (upd.busy) return;
        upd.busy = true;
        toast(linux ? 'Opening release page…' : 'Downloading update…');
        try { await api.installUpdate(info.release_url); } catch (e) { toast(e); }
        upd.busy = false;
        closeModal('update');
      }, 'btn primary')),
  ], { backdropClose: true });
  return m;
}

export async function checkForUpdates(manual) {
  if (upd.os === 'android' || upd.busy || isOpen('update')) return;
  const label = $('btn-version');
  if (manual) label.disabled = true;
  try {
    const info = await api.checkUpdate();
    if (info.available) {
      if (manual || (!st.session && upd.dismissed !== info.latest)) showUpdateModal(info);
    } else if (manual) {
      toast(`You're up to date (v${upd.current}).`);
    }
  } catch (e) {
    if (manual) toast(e);
  } finally {
    label.disabled = false;
  }
}

export async function initUpdater() {
  const label = $('btn-version');
  try {
    const [version, os] = await api.getAppInfo();
    upd.current = version; upd.os = os;
    label.textContent = `v${version}`;
  } catch (e) { console.error(e); return; }
  if (upd.os === 'android') { label.disabled = true; label.title = ''; return; }
  label.addEventListener('click', () => checkForUpdates(true));
  checkForUpdates(false);
  setInterval(() => checkForUpdates(false), 30 * 60 * 1000);
}