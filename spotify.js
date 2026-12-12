/* Disco Bingo · Spotify in sola lettura (solo per l'host).
   Legge le playlist dell'host e i brani di quella scelta; la musica la riproduce l'app Spotify,
   che Disco Bingo apre con un link al brano. Nessun controllo della riproduzione via API.
   L'elenco dei brani è una cache temporanea: scade dopo 12 ore e si cancella con «Scollega».
   Login PKCE: nessun segreto in questo file. Il Client ID va in config.js.
   I token restano solo su questo dispositivo, cifrati (AES-GCM) con una chiave non esportabile. */
(function () {
  const API = 'https://api.spotify.com/v1', ACC = 'https://accounts.spotify.com';
  const SCOPES = 'playlist-read-private playlist-read-collaborative';
  const K = { tok: 'discobingo-sp', pkce: 'discobingo-sp-pkce', list: 'discobingo-sp-list', plid: 'discobingo-sp-plid' };
  const TTL = 12 * 3600e3;
  const ls = {
    get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null') } catch (e) { return null } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch (e) {} },
    del(k) { try { localStorage.removeItem(k) } catch (e) {} }
  };
  const cid = () => { const c = (window.DISCO_CONFIG || {}).spotifyClientId; return typeof c === 'string' && /^[0-9a-f]{32}$/i.test(c.trim()) ? c.trim() : '' };
  const redirect = () => location.origin + location.pathname.replace(/index\.html$/, '');
  const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const b64 = u8 => btoa(String.fromCharCode(...u8));
  const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const rand = n => { const a = new Uint8Array(n), cs = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~'; crypto.getRandomValues(a); return Array.from(a, x => cs[x % cs.length]).join('') };
  const later = (ms, v) => new Promise(r => setTimeout(() => r(v), ms));

  /* ---- tokens encrypted at rest: the key lives in IndexedDB and cannot be exported ---- */
  let keyP = null;
  function getKey() {
    if (keyP) return keyP;
    const p = new Promise(res => {
      try {
        if (!window.indexedDB || !(window.crypto && crypto.subtle)) return res(null);
        const r = indexedDB.open('discobingo-keys', 1);
        r.onupgradeneeded = () => { try { r.result.createObjectStore('k') } catch (e) {} };
        r.onerror = r.onblocked = () => res(null);
        r.onsuccess = () => {
          const db = r.result; let g;
          try { g = db.transaction('k', 'readonly').objectStore('k').get('sp') } catch (e) { return res(null) }
          g.onerror = () => res(null);
          g.onsuccess = async () => {
            if (g.result) return res(g.result);
            try {
              const k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
              const tx = db.transaction('k', 'readwrite');
              tx.objectStore('k').put(k, 'sp');
              tx.oncomplete = () => res(k); tx.onerror = tx.onabort = () => res(null);
            } catch (e) { res(null) }
          };
        };
      } catch (e) { res(null) }
    });
    keyP = Promise.race([p, later(4000, null)]);
    return keyP;
  }
  async function saveTok(t) {
    if (!t) { ls.del(K.tok); return }
    const key = await getKey();
    if (!key) { ls.set(K.tok, t); return }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(t)));
    ls.set(K.tok, { v: 2, iv: b64(iv), ct: b64(new Uint8Array(ct)) });
  }
  async function loadTok() {
    const raw = ls.get(K.tok);
    if (!raw) return null;
    if (raw.ct) {
      try {
        const key = await getKey(); if (!key) return null;
        const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(raw.iv) }, key, unb64(raw.ct));
        return JSON.parse(new TextDecoder().decode(pt));
      } catch (e) { ls.del(K.tok); return null }
    }
    if (raw.rt) { await saveTok(raw).catch(() => {}); return raw }
    return null;
  }

  let tok = null, me = null;
  let list = (() => { const j = ls.get(K.list); if (j && Array.isArray(j.tracks) && Date.now() - (+j.at || 0) < TTL) return j; ls.del(K.list); return null })();
  const init = loadTok().then(t => { tok = t }, () => { tok = null });

  function err(code, msg, status) { const e = new Error(msg || code); e.code = code; e.status = status || 0; return e }

  async function tokenReq(params) {
    const r = await fetch(ACC + '/api/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw err('auth', j.error_description || j.error || 'token', r.status);
    tok = { at: j.access_token, rt: j.refresh_token || (tok && tok.rt) || '', exp: Date.now() + (j.expires_in || 3600) * 1000 - 60000, cid: params.client_id };
    await saveTok(tok).catch(() => {});
    return tok;
  }
  async function refresh() {
    if (!tok || !tok.rt) throw err('auth', 'login');
    try { return await tokenReq({ grant_type: 'refresh_token', refresh_token: tok.rt, client_id: tok.cid || cid() }) }
    catch (e) { if (e.status === 400) { tok = null; ls.del(K.tok) } throw e }
  }
  async function bearer() { await init; if (!tok) throw err('auth', 'login'); if (Date.now() > tok.exp) await refresh(); return tok.at }

  async function api(method, path, again) {
    const at = await bearer();
    const r = await fetch(API + path, { method, headers: { Authorization: 'Bearer ' + at }, cache: 'no-store' });
    if (r.status === 401 && !again) { await refresh(); return api(method, path, true) }
    if (r.status === 204 || r.status === 202) return null;
    const j = await r.json().catch(() => null);
    if (!r.ok) throw err(r.status === 429 ? 'rate' : r.status === 403 ? 'forbidden' : r.status === 404 ? 'notfound' : 'http', (j && j.error && j.error.message) || ('HTTP ' + r.status), r.status);
    return j;
  }

  const year = d => { const m = /^(\d{4})/.exec(d || ''); return m ? +m[1] : 0 };
  function slim(t) {
    if (!t || (t.type && t.type !== 'track') || t.is_local || !t.id) return null;
    const al = t.album || {};
    const img = (al.images || []).slice().sort((a, b) => (a.width || 0) - (b.width || 0)).find(i => (i.width || 0) >= 250) || (al.images || [])[0];
    return { i: t.id, t: String(t.name || ''), a: (t.artists || []).map(a => a.name).filter(Boolean).join(', '), y: year(al.release_date), img: img && img.url || '' };
  }

  window.SP = {
    cid, redirect, init,
    ready: () => !!cid(),
    linked: () => !!(tok && tok.rt),
    me: () => me,
    list() { if (list && Date.now() - (+list.at || 0) > TTL) { list = null; ls.del(K.list) } return list },
    lastId: () => { const v = ls.get(K.plid); return typeof v === 'string' ? v : '' },
    async login() {
      const c = cid(); if (!c) throw err('config', 'clientId');
      if (!(window.crypto && crypto.subtle)) throw err('https', 'crypto');
      const verifier = rand(64), state = rand(16);
      const ch = b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      ls.set(K.pkce, { v: verifier, s: state, r: redirect(), back: location.hash || '' });
      const q = new URLSearchParams({ client_id: c, response_type: 'code', redirect_uri: redirect(), code_challenge_method: 'S256', code_challenge: ch, scope: SCOPES, state });
      location.assign(ACC + '/authorize?' + q.toString());
    },
    /* call once on load, before routing: completes the login after Spotify sends the host back */
    async handleRedirect() {
      const u = new URL(location.href), code = u.searchParams.get('code'), state = u.searchParams.get('state'), e = u.searchParams.get('error');
      if (!code && !e) return null;
      const p = ls.get(K.pkce); ls.del(K.pkce);
      history.replaceState(null, '', u.pathname + (p && p.back ? p.back : '#opzioni'));
      if (e) return { error: e === 'access_denied' ? 'denied' : e };
      if (!p || p.s !== state) return { error: 'state' };
      await init;
      try { await tokenReq({ grant_type: 'authorization_code', code, redirect_uri: p.r, client_id: cid(), code_verifier: p.v }); return { ok: true } }
      catch (x) { return { error: x.message || 'token' } }
    },
    /* disconnect: everything Spotify gave us leaves this device at once */
    logout() { tok = null; me = null; list = null; ls.del(K.tok); ls.del(K.list); ls.del(K.plid) },
    async profile() { me = await api('GET', '/me'); return me },
    async playlists() {
      const out = []; let path = '/me/playlists?limit=50';
      for (let n = 0; path && n < 6; n++) {
        const j = await api('GET', path);
        for (const p of (j && j.items) || []) if (p && p.id) out.push({ id: p.id, name: p.name || '', n: (p.items && p.items.total) || (p.tracks && p.tracks.total) || 0 });
        path = j && j.next ? j.next.replace(API, '') : '';
      }
      return out;
    },
    async load(id, name, onProgress) {
      if (!name) { try { const j = await api('GET', `/playlists/${encodeURIComponent(id)}?fields=name`); name = (j && j.name) || '' } catch (e) {} }
      const tracks = []; let total = 0, path = `/playlists/${encodeURIComponent(id)}/items?limit=50&offset=0`;
      for (let n = 0; path && n < 60; n++) {
        const j = await api('GET', path);
        const items = (j && j.items) || [];
        total = (j && j.total) || total;
        for (const it of items) { const s = slim(it && (it.item || it.track)); if (s) tracks.push(s) }
        if (onProgress) onProgress(tracks.length, total);
        path = items.length && j && j.next ? j.next.replace(API, '') : '';
      }
      const seen = new Set(), uniq = tracks.filter(t => !seen.has(t.i) && seen.add(t.i));
      list = { id, name: name || '', at: Date.now(), tracks: uniq };
      ls.set(K.list, list); ls.set(K.plid, id);
      return list;
    },
    clearList() { list = null; ls.del(K.list); ls.del(K.plid) },
    trackUrl: id => 'https://open.spotify.com/track/' + encodeURIComponent(id),
    parseLink(s) { const m = /playlist[/:]([A-Za-z0-9]{10,40})/.exec(String(s || '')); return m ? m[1] : (/^[A-Za-z0-9]{22}$/.test(String(s || '').trim()) ? String(s).trim() : '') }
  };
})();
