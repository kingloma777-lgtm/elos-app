'use strict';

// Single allowlist for every shell.openExternal path (window-open handler
// and app:open-external IPC): WhatsApp and Temo's own site, https only.
// Anything else a renderer asks to open stays closed.
function allowedExternalUrl(raw) {
  let url;
  try { url = new URL(String(raw || '')); } catch (_err) { return null; }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  if (host === 'wa.me' || host === 'inseka.net' || host.endsWith('.inseka.net')) {
    return url.toString();
  }
  return null;
}

module.exports = { allowedExternalUrl };
