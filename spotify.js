/* Disco Bingo · Spotify (solo per l'host: login PKCE, playlist, dispositivo, riproduzione).
   Il Client ID va in config.js. Nessun segreto in questo file. */
(function () {
  const API = 'https://api.spotify.com/v1', ACC = 'https://accounts.spotify.com';
  const SCOPES = 'user-read-private user-read-playback-state user-modify-playback-state playlist-read-private playlist-read-collaborative';
  const K = { tok: 'discobingo-sp', pkce: 'discobingo-sp-pkce', list: 'discobingo-sp-list' };
  const ls = {
    get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null') } catch (e) { return null } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch (e) {} },
    del(k) { try { localStorage.removeItem(k) } catch (e) {} }
  };
  const cid = () => { const c = (window.DISCO_CONFIG || {}).spotifyClientId; return typeof c === 'string' && /^[0-9a-f]{32}$/i.test(c.trim()) ? c.trim() : '' };
  const redirect = () => location.origin + location.pathname.replace(/index\.html$/, '');
  const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const rand = n => { const a = new Uint8Array(n), cs = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~'; crypto.getRandomValues(a); return Array.from(a, x => cs[x % cs.length]).join('') };

  let tok = ls.get(K.tok);
  let list = ls.get(K.list);
  let me = null;

  function err(code, msg, status) { const e = new Error(msg || code); e.code = code; e.status = status || 0; return e }

  async function tokenReq(params) {
    const r = await fetch(ACC + '/api/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw err('auth', j.error_description || j.error || 'token', r.status);
    tok = { at: j.access_token, rt: j.refresh_token || (tok && tok.rt) || '', exp: Date.now() + (j.expires_in || 3600) * 1000 - 60000, cid: params.client_id };
    ls.set(K.tok, tok);
    return tok;
  }
  async function refresh() {
    if (!tok || !tok.rt) throw err('auth', 'login');
    try { return await tokenReq({ grant_type: 'refresh_token', refresh_token: tok.rt, client_id: tok.cid || cid() }) }
    catch (e) { if (e.status === 400) { tok = null; ls.del(K.tok) } throw e }
  }
  async function bearer() { if (!tok) throw err('auth', 'login'); if (Date.now() > tok.exp) await refresh(); return tok.at }

  async function api(method, path, body, again) {
    const at = await bearer();
    const r = await fetch(API + path, { method, headers: Object.assign({ Authorization: 'Bearer ' + at }, body ? { 'Content-Type': 'application/json' } : {}), body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401 && !again) { await refresh(); return api(method, path, body, true) }
    if (r.status === 204 || r.status === 202) return null;
    const j = await r.json().catch(() => null);
    if (!r.ok) {
      const reason = j && j.error && (j.error.reason || j.error.message) || '';
      throw err(r.status === 403 && /PREMIUM/i.test(reason) ? 'premium' : r.status === 404 && /NO_ACTIVE_DEVICE|device/i.test(reason) ? 'device' : r.status === 429 ? 'rate' : r.status === 403 ? 'forbidden' : r.status === 404 ? 'notfound' : 'http', reason || ('HTTP ' + r.status), r.status);
    }
    return j;
  }

  const year = d => { const m = /^(\d{4})/.exec(d || ''); return m ? +m[1] : 0 };
  function slim(t) {
    if (!t || t.type && t.type !== 'track' || t.is_local || !t.uri || !/^spotify:track:/.test(t.uri)) return null;
    const al = t.album || {};
    const img = (al.images || []).slice().sort((a, b) => (a.width || 0) - (b.width || 0)).find(i => (i.width || 0) >= 250) || (al.images || [])[0];
    return { i: t.id, u: t.uri, t: String(t.name || '').slice(0, 120), a: (t.artists || []).map(a => a.name).filter(Boolean).join(', ').slice(0, 120), y: year(al.release_date), img: img && img.url || '' };
  }

  const SP = window.SP = {
    cid, redirect,
    ready: () => !!cid(),
    linked: () => !!(tok && tok.rt),
    list: () => list,
    me: () => me,
    async login() {
      const c = cid(); if (!c) throw err('config', 'clientId');
      if (!(window.crypto && crypto.subtle)) throw err('https', 'crypto');
      const verifier = rand(64), state = rand(16);
      const ch = b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      ls.set(K.pkce, { v: verifier, s: state, r: redirect(), back: location.hash || '' });
      const q = new URLSearchParams({ client_id: c, response_type: 'code', redirect_uri: redirect(), code_challenge_method: 'S256', code_challenge: ch, scope: SCOPES, state });
      location.assign(ACC + '/authorize?' + q.toString());
    },
    /* call once on load: completes the login after Spotify sends the host back */
    async handleRedirect() {
      const u = new URL(location.href), code = u.searchParams.get('code'), state = u.searchParams.get('state'), e = u.searchParams.get('error');
      if (!code && !e) return null;
      const p = ls.get(K.pkce); ls.del(K.pkce);
      history.replaceState(null, '', u.pathname + (p && p.back ? p.back : '#opzioni'));
      if (e) return { error: e === 'access_denied' ? 'denied' : e };
      if (!p || p.s !== state) return { error: 'state' };
      try { await tokenReq({ grant_type: 'authorization_code', code, redirect_uri: p.r, client_id: cid(), code_verifier: p.v }); return { ok: true } }
      catch (x) { return { error: x.message || 'token' } }
    },
    logout() { tok = null; me = null; ls.del(K.tok) },
    async profile() { me = await api('GET', '/me'); return me },
    async playlists() {
      const out = []; let path = '/me/playlists?limit=50';
      for (let n = 0; path && n < 6; n++) {
        const j = await api('GET', path);
        for (const p of (j && j.items) || []) if (p && p.id) out.push({ id: p.id, name: p.name || 'Senza nome', own: !!(me && p.owner && p.owner.id === me.id), collab: !!p.collaborative, n: (p.items && p.items.total) || (p.tracks && p.tracks.total) || 0 });
        path = j && j.next ? j.next.replace(API, '') : '';
      }
      return out;
    },
    async load(id, name, onProgress) {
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
      ls.set(K.list, list);
      return list;
    },
    clearList() { list = null; ls.del(K.list) },
    async devices() { const j = await api('GET', '/me/player/devices'); return ((j && j.devices) || []).filter(d => d && d.id && !d.is_restricted).map(d => ({ id: d.id, name: d.name || 'Dispositivo', type: d.type || '', active: !!d.is_active })) },
    async play(track, dev) {
      const q = dev ? '?device_id=' + encodeURIComponent(dev) : '';
      try { await api('PUT', '/me/player/play' + q, { uris: [track.u], position_ms: 0 }) }
      catch (e) {
        if (!dev || !(e.code === 'device' || e.code === 'notfound')) throw e;
        await api('PUT', '/me/player', { device_ids: [dev], play: false });
        await new Promise(r => setTimeout(r, 350));
        await api('PUT', '/me/player/play' + q, { uris: [track.u], position_ms: 0 });
      }
    },
    async pause(dev) { try { await api('PUT', '/me/player/pause' + (dev ? '?device_id=' + encodeURIComponent(dev) : '')) } catch (e) { if (e.code !== 'forbidden' && e.code !== 'device' && e.code !== 'notfound') throw e } },
    parseLink(s) { const m = /playlist[/:]([A-Za-z0-9]{10,40})/.exec(String(s || '')); return m ? m[1] : (/^[A-Za-z0-9]{22}$/.test(String(s || '').trim()) ? String(s).trim() : '') }
  };
})();
