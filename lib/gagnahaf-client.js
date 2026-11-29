/**
 * gagnahaf-client.js — browser drop-in for the subset of supabase-js v2 that fjarapp uses,
 * backed by fjarapp-thjonn (Hono + Better Auth + Postgres 17). Exposes window.supabase.createClient.
 *
 * @orchestrator Magnus Smárason | smarason.is
 * @created 2026-11-28
 *
 * Surface: auth.{signInWithPassword, signOut, refreshSession, updateUser, getSession, getUser, onAuthStateChange}
 *          from(t).{select, insert, update, upsert, delete, eq, neq, gt, gte, lt, lte, like, ilike, in, is, not, match,
 *                   order, range, limit, single, maybeSingle}
 *          storage.from(b).{upload, createSignedUrls, createSignedUrl, remove}
 *          channel(name).on('postgres_changes', filter, cb).subscribe(statusCb) · removeChannel · removeAllChannels
 * Errors are PostgREST-shaped { code, message, details, hint }; network failures carry code ''.
 * Session JSON is stored under 'sb-<first host label>-auth-token', the key app.js reads.
 */
(function (g) {
  'use strict';

  function memoryStorage() { var m = {}; return { getItem: function (k) { return k in m ? m[k] : null; }, setItem: function (k, v) { m[k] = String(v); }, removeItem: function (k) { delete m[k]; } }; }
  function defaultStorage() { try { var s = g.localStorage; s.getItem('x'); return s; } catch (e) { return memoryStorage(); } }
  function netError(e) { return { message: (e && e.name ? e.name : 'FetchError') + ': ' + (e && e.message ? e.message : String(e)), details: String((e && e.stack) || ''), hint: '', code: '' }; }
  function pgError(body, status) {
    body = body || {};
    return { code: body.code != null ? String(body.code) : '', message: String(body.message || body.error_description || body.error || ('HTTP ' + status)), details: body.details != null ? body.details : null, hint: body.hint != null ? body.hint : null };
  }
  function authError(body, status) { var e = new Error((body && (body.message || body.error_description)) || ('HTTP ' + status)); e.name = 'AuthApiError'; e.status = status; e.code = body && body.code; return e; }
  function encodePath(p) { return String(p).split('/').map(encodeURIComponent).join('/'); }

  function createClient(supabaseUrl, supabaseKey, options) {
    var url = String(supabaseUrl).replace(/\/+$/, '');
    var authOpts = (options && options.auth) || {};
    var storage = authOpts.storage || (authOpts.persistSession === false ? memoryStorage() : defaultStorage());
    var storageKey = authOpts.storageKey || ('sb-' + new URL(url).hostname.split('.')[0] + '-auth-token');
    var listeners = [];
    var channels = [];
    var lastRefresh = 0;

    function loadSession() {
      try { var s = JSON.parse(storage.getItem(storageKey)); return s && s.access_token && s.user ? s : null; } catch (e) { return null; }
    }
    var session = loadSession();
    function setSession(s) { session = s; try { storage.setItem(storageKey, JSON.stringify(s)); } catch (e) { /* storage full/blocked */ } }
    function clearSession() { session = null; try { storage.removeItem(storageKey); } catch (e) { /* */ } }
    function emit(ev, s) { listeners.slice().forEach(function (l) { try { l.callback(ev, s); } catch (e) { console.error(e); } }); }

    function headers(extra) {
      var h = { apikey: supabaseKey || '' };
      var s = session || loadSession();
      if (s) h.authorization = 'Bearer ' + s.access_token;
      for (var k in extra) h[k] = extra[k];
      return h;
    }
    // Resolves { status, body } or rejects on network failure.
    function http(method, path, body, extraHeaders, rawBody) {
      var init = { method: method, headers: headers(extraHeaders || (rawBody ? {} : { 'content-type': 'application/json' })), cache: 'no-store' };
      if (rawBody !== undefined) init.body = rawBody; else if (body !== undefined) init.body = JSON.stringify(body);
      return fetch(url + path, init).then(function (res) {
        if (res.status === 204) return { status: 204, body: null };
        var json = /^application\/json\b/i.test(res.headers.get('content-type') || '');
        return res.text().then(function (t) {
          var b = null; try { b = t && json ? JSON.parse(t) : null; } catch (e) { b = null; json = false; }
          // A 2xx that is not this server's JSON (a proxy's HTML fallback, a captive portal) must never
          // acknowledge a write: report it as a network failure so the app keeps the change queued.
          if (!json && res.status >= 200 && res.status < 300) throw new TypeError('unexpected non-JSON response (' + res.status + ')');
          if (!json) b = { message: t };
          return { status: res.status, body: b };
        });
      });
    }

    // ---------------- auth ----------------
    function refreshSession() {
      var s = session || loadSession();
      if (!s) return Promise.resolve({ data: { session: null, user: null }, error: authError({ message: 'Auth session missing!' }, 400) });
      return http('POST', '/auth/v1/token?grant_type=refresh_token', { refresh_token: s.refresh_token }).then(function (r) {
        if (r.status === 200) { setSession(r.body); lastRefresh = Date.now(); emit('TOKEN_REFRESHED', r.body); return { data: { session: r.body, user: r.body.user }, error: null }; }
        if (r.status >= 400 && r.status < 500) { clearSession(); emit('SIGNED_OUT', null); }
        return { data: { session: null, user: null }, error: authError(r.body, r.status) };
      }, function (e) { return { data: { session: null, user: null }, error: authError({ message: netError(e).message }, 0) }; });
    }

    var auth = {
      signInWithPassword: function (cred) {
        return http('POST', '/auth/v1/token?grant_type=password', { email: cred && cred.email, password: cred && cred.password }).then(function (r) {
          if (r.status !== 200) return { data: { user: null, session: null }, error: authError(r.body, r.status) };
          setSession(r.body); lastRefresh = Date.now(); emit('SIGNED_IN', r.body);
          return { data: { user: r.body.user, session: r.body }, error: null };
        }, function (e) { return { data: { user: null, session: null }, error: authError({ message: netError(e).message }, 0) }; });
      },
      signOut: function (opts) {
        var scope = (opts && opts.scope) || 'global';
        var s = session || loadSession();
        var done = function () { clearSession(); emit('SIGNED_OUT', null); return { error: null }; };
        if (scope === 'local' || !s) return Promise.resolve(done());
        return http('POST', '/auth/v1/logout?scope=' + encodeURIComponent(scope)).then(function (r) {
          if (r.status >= 500) return { error: authError(r.body, r.status) };   // keep the session; app retries with scope 'local'
          return done();
        }, function (e) { return { error: authError({ message: netError(e).message }, 0) }; });
      },
      refreshSession: refreshSession,
      getSession: function () {
        var s = session || loadSession();
        if (!s) return Promise.resolve({ data: { session: null }, error: null });
        if (s.expires_at && s.expires_at * 1000 < Date.now()) {
          return refreshSession().then(function (r) { return { data: { session: r.data.session }, error: r.error }; });
        }
        session = s;
        return Promise.resolve({ data: { session: s }, error: null });
      },
      getUser: function () {
        return http('GET', '/auth/v1/user').then(function (r) {
          return r.status === 200 ? { data: { user: r.body }, error: null } : { data: { user: null }, error: authError(r.body, r.status) };
        }, function (e) { return { data: { user: null }, error: authError({ message: netError(e).message }, 0) }; });
      },
      updateUser: function (attrs) {
        return http('PUT', '/auth/v1/user', attrs || {}).then(function (r) {
          if (r.status !== 200) return { data: { user: null }, error: authError(r.body, r.status) };
          if (session) { session.user = r.body; setSession(session); }
          emit('USER_UPDATED', session);
          return { data: { user: r.body }, error: null };
        }, function (e) { return { data: { user: null }, error: authError({ message: netError(e).message }, 0) }; });
      },
      onAuthStateChange: function (callback) {
        var sub = { id: Math.random().toString(36).slice(2), callback: callback, unsubscribe: function () { listeners = listeners.filter(function (l) { return l !== sub; }); } };
        listeners.push(sub);
        Promise.resolve().then(function () { if (listeners.indexOf(sub) >= 0) callback('INITIAL_SESSION', session || loadSession()); });
        return { data: { subscription: sub } };
      },
    };

    // Sliding session: touch the server every 6 h while the page lives (Better Auth extends expiry on use).
    if (authOpts.autoRefreshToken !== false && typeof setInterval === 'function') {
      var tick = function () {
        if (!(session || loadSession())) return;
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        if (Date.now() - lastRefresh > 6 * 3600e3) { lastRefresh = Date.now(); refreshSession(); }
      };
      var iv = setInterval(tick, 60e3); if (iv && iv.unref) iv.unref();
      var t0 = setTimeout(tick, 1500); if (t0 && t0.unref) t0.unref();
    }

    // ---------------- query builder ----------------
    function Builder(table) { this.q = { table: table, op: 'select', select: '*', filters: [], order: [] }; }
    Builder.prototype = {
      select: function (cols, o) {
        o = o || {};
        if (this.q.op === 'select') { this.q.select = cols || '*'; if (o.count) this.q.count = o.count; if (o.head) this.q.head = true; }
        else { this.q.returning = true; this.q.select = cols || '*'; }
        return this;
      },
      insert: function (v) { this.q.op = 'insert'; this.q.values = v; return this; },
      upsert: function (v, o) { o = o || {}; this.q.op = 'upsert'; this.q.values = v; if (o.onConflict) this.q.onConflict = o.onConflict; if (o.ignoreDuplicates) this.q.ignoreDuplicates = true; return this; },
      update: function (v) { this.q.op = 'update'; this.q.values = v; return this; },
      delete: function () { this.q.op = 'delete'; return this; },
      _f: function (c, op, v) { this.q.filters.push([c, op, v]); return this; },
      eq: function (c, v) { return this._f(c, 'eq', v); },
      neq: function (c, v) { return this._f(c, 'neq', v); },
      gt: function (c, v) { return this._f(c, 'gt', v); },
      gte: function (c, v) { return this._f(c, 'gte', v); },
      lt: function (c, v) { return this._f(c, 'lt', v); },
      lte: function (c, v) { return this._f(c, 'lte', v); },
      like: function (c, v) { return this._f(c, 'like', v); },
      ilike: function (c, v) { return this._f(c, 'ilike', v); },
      in: function (c, v) { return this._f(c, 'in', v); },
      is: function (c, v) { return this._f(c, 'is', v); },
      not: function (c, op, v) {
        if (op === 'in' && typeof v === 'string') v = v.replace(/^\(|\)$/g, '').split(',').map(function (x) { return x.trim().replace(/^"|"$/g, ''); });
        if (op === 'is' && typeof v === 'string') v = v === 'null' ? null : v === 'true' ? true : v === 'false' ? false : v;
        return this._f(c, 'not.' + op, v);
      },
      match: function (o) { for (var k in o) this.eq(k, o[k]); return this; },
      order: function (col, o) { o = o || {}; this.q.order.push({ col: col, ascending: o.ascending !== false, nullsFirst: o.nullsFirst }); return this; },
      limit: function (n) { this.q.limit = n; return this; },
      range: function (from, to) { this.q.offset = from; this.q.limit = to - from + 1; return this; },
      single: function () { this.q.single = 'single'; return this; },
      maybeSingle: function () { this.q.single = 'maybe'; return this; },
      then: function (onOk, onErr) {
        var q = this.q;
        return http('POST', '/rest/v1/query', q).then(function (r) {
          var ok = r.status >= 200 && r.status < 300;
          return ok
            ? { data: r.body ? r.body.data : null, error: null, count: r.body && r.body.count != null ? r.body.count : null, status: r.status, statusText: 'OK' }
            : { data: null, error: pgError(r.body, r.status), count: null, status: r.status, statusText: '' };
        }, function (e) { return { data: null, error: netError(e), count: null, status: 0, statusText: '' }; }).then(onOk, onErr);
      },
    };

    // ---------------- storage ----------------
    function bucketApi(bucket) {
      var b = encodeURIComponent(bucket);
      var fail = function (r) { var e = new Error((r.body && r.body.message) || ('HTTP ' + r.status)); e.name = 'StorageApiError'; e.statusCode = String(r.status); e.error = r.body && r.body.code; return { data: null, error: e }; };
      var down = function (e) { var x = new Error(netError(e).message); x.name = 'StorageUnknownError'; return { data: null, error: x }; };
      return {
        upload: function (path, body, o) {
          o = o || {};
          var ct = o.contentType || (body && body.type) || 'application/octet-stream';
          return http('POST', '/storage/v1/object/' + b + '/' + encodePath(path), undefined, { 'content-type': ct, 'x-upsert': String(!!o.upsert) }, body)
            .then(function (r) { return r.status === 200 ? { data: { path: path, id: r.body.Id, fullPath: r.body.Key }, error: null } : fail(r); }, down);
        },
        createSignedUrls: function (paths, expiresIn) {
          return http('POST', '/storage/v1/object/sign/' + b, { paths: paths, expiresIn: expiresIn })
            .then(function (r) { return r.status === 200 ? { data: r.body.map(function (x) { return { path: x.path, signedUrl: x.signedURL, error: x.error }; }), error: null } : fail(r); }, down);
        },
        createSignedUrl: function (path, expiresIn) {
          return this.createSignedUrls([path], expiresIn).then(function (r) {
            if (r.error) return r;
            var x = r.data[0];
            return x && x.signedUrl ? { data: { signedUrl: x.signedUrl }, error: null } : { data: null, error: Object.assign(new Error(x ? x.error : 'not found'), { name: 'StorageApiError', statusCode: '400' }) };
          });
        },
        remove: function (paths) {
          return http('DELETE', '/storage/v1/object/' + b, { prefixes: paths })
            .then(function (r) { return r.status === 200 ? { data: r.body, error: null } : fail(r); }, down);
        },
      };
    }

    // ---------------- realtime (SSE over fetch: token stays in a header, not the URL) ----------------
    function channel(name) {
      var handlers = [], statusCb = null, closed = false, attempt = 0, timer = null, ctrl = null;
      function status(s, e) { if (statusCb) { try { statusCb(s, e); } catch (x) { console.error(x); } } }
      function dispatch(block) {
        var ev = 'message', data = '';
        block.split('\n').forEach(function (line) {
          if (line.charAt(0) === ':') return;
          if (line.indexOf('event:') === 0) ev = line.slice(6).trim();
          else if (line.indexOf('data:') === 0) data += line.slice(5).trim();
        });
        if (ev === 'ready') { attempt = 0; status('SUBSCRIBED'); return; }
        if (ev !== 'change') return;
        var m; try { m = JSON.parse(data); } catch (e) { return; }
        var p = { schema: m.schema, table: m.table, eventType: m.eventType, commit_timestamp: new Date().toISOString(), new: {}, old: {}, errors: null };
        handlers.forEach(function (h) {
          var f = h.filter || {};
          if (f.event && f.event !== '*' && f.event !== m.eventType) return;
          if (f.schema && f.schema !== m.schema) return;
          if (f.table && f.table !== m.table) return;
          try { h.cb(p); } catch (e) { console.error(e); }
        });
      }
      function retry(e) {
        if (closed) return;
        status('CHANNEL_ERROR', e);
        attempt++;
        timer = setTimeout(connect, Math.min(30000, 1000 * Math.pow(2, Math.min(attempt, 5))));
      }
      function connect() {
        if (closed) return;
        ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        fetch(url + '/realtime/v1/stream', { method: 'POST', headers: headers({ 'content-type': 'application/json', accept: 'text/event-stream' }), body: '{}', cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
          .then(function (res) {
            if (!res.ok || !res.body) throw new Error('realtime HTTP ' + res.status);
            var reader = res.body.getReader(), dec = new TextDecoder(), buf = '';
            function pump() {
              return reader.read().then(function (x) {
                if (x.done) throw new Error('realtime stream ended');
                buf += dec.decode(x.value, { stream: true }).replace(/\r\n/g, '\n');
                var i;
                while ((i = buf.indexOf('\n\n')) >= 0) { dispatch(buf.slice(0, i)); buf = buf.slice(i + 2); }
                return pump();
              });
            }
            return pump();
          })
          .catch(retry);
      }
      var ch = {
        topic: 'realtime:' + name,
        on: function (type, filter, cb) { if (type === 'postgres_changes') handlers.push({ filter: filter, cb: cb }); return ch; },
        subscribe: function (cb) { statusCb = cb || null; closed = false; connect(); return ch; },
        unsubscribe: function () {
          if (closed) return Promise.resolve('ok');
          closed = true; clearTimeout(timer); if (ctrl) ctrl.abort(); status('CLOSED');
          return Promise.resolve('ok');
        },
      };
      channels.push(ch);
      return ch;
    }

    return {
      auth: auth,
      from: function (table) { return new Builder(table); },
      storage: { from: bucketApi },
      channel: channel,
      removeChannel: function (ch) { channels = channels.filter(function (c) { return c !== ch; }); return ch.unsubscribe(); },
      removeAllChannels: function () { var all = channels; channels = []; return Promise.all(all.map(function (c) { return c.unsubscribe(); })); },
      getChannels: function () { return channels.slice(); },
    };
  }

  g.supabase = { createClient: createClient };
})(typeof window !== 'undefined' ? window : globalThis);
