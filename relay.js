/**
 * relay.js — Phone ⇄ TV messages over MQTT (public broker, secure WebSocket)
 *
 * Shared by the TV app (js/relay.js) and the phone page (phone/relay.js) —
 * the two copies must stay identical (tests/run.js checks this).
 *
 * Public brokers let anyone listen to any topic, so nothing readable or
 * forgeable goes over them:
 *   - The pairing code (16 characters, ~80 bits) never leaves the QR code / TV screen.
 *   - The topic is a one-way hash of the code — seeing it reveals nothing.
 *   - Every message is encrypted (HMAC-SHA256 keystream) and signed
 *     (HMAC-SHA256, encrypt-then-MAC) with keys derived from the code.
 *   - Messages older than 15 minutes, or seen before, are dropped (no replays).
 * Plain JavaScript (no WebCrypto), so it runs on 2020 TVs and any phone.
 *
 * Uses Eclipse Paho (paho-mqtt.min.js) for MQTT. If a broker can't be reached,
 * the next one in the list is tried.
 *
 *   var r = new Relay({ brokers: [...], code: 'abcd...16 chars', me: 'tv',
 *                       onMessage: function(msg) {}, onStatus: function(state, host) {} });
 *   r.start();  r.send({ t: 'key', k: 'up' });  r.stop();
 */
(function(root) {

    // ─── SHA-256 / HMAC (FIPS 180-4, RFC 2104) ──────────────────────
    var K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    function ror(x, n) { return (x >>> n) | (x << (32 - n)); }

    function sha256(bytes) {
        var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
        var l = bytes.length, n = ((l + 9 + 63) >> 6) << 6, m = new Uint8Array(n), w = new Array(64), i, off;
        m.set(bytes);
        m[l] = 0x80;
        var hi = Math.floor(l / 0x20000000), lo = (l << 3) >>> 0;
        m[n - 8] = hi >>> 24; m[n - 7] = hi >>> 16; m[n - 6] = hi >>> 8; m[n - 5] = hi;
        m[n - 4] = lo >>> 24; m[n - 3] = lo >>> 16; m[n - 2] = lo >>> 8; m[n - 1] = lo;
        for (off = 0; off < n; off += 64) {
            for (i = 0; i < 16; i++) w[i] = (m[off + 4 * i] << 24) | (m[off + 4 * i + 1] << 16) | (m[off + 4 * i + 2] << 8) | m[off + 4 * i + 3];
            for (i = 16; i < 64; i++) {
                var s0 = ror(w[i - 15], 7) ^ ror(w[i - 15], 18) ^ (w[i - 15] >>> 3);
                var s1 = ror(w[i - 2], 17) ^ ror(w[i - 2], 19) ^ (w[i - 2] >>> 10);
                w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
            }
            var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
            for (i = 0; i < 64; i++) {
                var t1 = (h + (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
                var t2 = ((ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
                h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
            }
            H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
            H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
        }
        var out = new Uint8Array(32);
        for (i = 0; i < 8; i++) { out[4 * i] = H[i] >>> 24; out[4 * i + 1] = H[i] >>> 16; out[4 * i + 2] = H[i] >>> 8; out[4 * i + 3] = H[i]; }
        return out;
    }

    function concat(a, b) { var r = new Uint8Array(a.length + b.length); r.set(a); r.set(b, a.length); return r; }

    function hmac(key, msg) {
        if (key.length > 64) key = sha256(key);
        var k = new Uint8Array(64), ip = new Uint8Array(64), op = new Uint8Array(64);
        k.set(key);
        for (var i = 0; i < 64; i++) { ip[i] = k[i] ^ 0x36; op[i] = k[i] ^ 0x5c; }
        return sha256(concat(op, sha256(concat(ip, msg))));
    }

    function utf8(s) {
        if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s);
        var b = unescape(encodeURIComponent(s)), out = new Uint8Array(b.length);
        for (var i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
        return out;
    }
    function fromUtf8(bytes) {
        if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
        var s = '';
        for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return decodeURIComponent(escape(s));
    }
    function hex(bytes) { var s = ''; for (var i = 0; i < bytes.length; i++) s += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16); return s; }
    function unhex(s) {
        if (!/^([0-9a-f]{2})*$/.test(s)) return null;
        var out = new Uint8Array(s.length / 2);
        for (var i = 0; i < out.length; i++) out[i] = parseInt(s.substr(2 * i, 2), 16);
        return out;
    }
    function b64(bytes) { var s = ''; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s); }
    function unb64(s) {
        var b;
        try { b = atob(s); } catch (e) { return null; }
        var out = new Uint8Array(b.length);
        for (var i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
        return out;
    }
    function randomBytes(n) {
        var out = new Uint8Array(n), c = root.crypto || root.msCrypto;
        if (c && c.getRandomValues) c.getRandomValues(out);
        else for (var i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256);
        return out;
    }
    function same(a, b) {                        // constant-time compare
        if (!a || !b || a.length !== b.length) return false;
        var d = 0;
        for (var i = 0; i < a.length; i++) d |= a[i] ^ b[i];
        return d === 0;
    }

    // ─── Keys, sealing, opening ─────────────────────────────────────
    var MAX_AGE_MS = 15 * 60000;

    /** Everything derived from the pairing code (the code itself is never sent) */
    function keys(code) {
        var master = sha256(utf8('tuiptv-remote-v2|' + String(code).toLowerCase()));
        return {
            enc: hmac(master, utf8('encrypt')),
            mac: hmac(master, utf8('sign')),
            topic: 'tuiptv/r/' + hex(hmac(master, utf8('topic'))).slice(0, 32)
        };
    }

    function keystream(encKey, nonce, len) {
        var out = new Uint8Array(len), block, ctr = 0, pos = 0;
        while (pos < len) {
            block = hmac(encKey, concat(nonce, new Uint8Array([ctr >>> 24, ctr >>> 16, ctr >>> 8, ctr])));
            for (var i = 0; i < 32 && pos < len; i++) out[pos++] = block[i];
            ctr++;
        }
        return out;
    }

    /** object → wire string { n: nonce, c: ciphertext, m: signature } */
    function seal(k, obj) {
        var nonce = randomBytes(12), pt = utf8(JSON.stringify(obj)), ks = keystream(k.enc, nonce, pt.length);
        var ct = new Uint8Array(pt.length);
        for (var i = 0; i < pt.length; i++) ct[i] = pt[i] ^ ks[i];
        var mac = hmac(k.mac, concat(nonce, ct)).subarray(0, 16);
        return JSON.stringify({ n: hex(nonce), c: b64(ct), m: hex(mac) });
    }

    /** wire string → object, or null if it isn't ours / was tampered with */
    function open(k, wire) {
        var w;
        try { w = JSON.parse(wire); } catch (e) { return null; }
        if (!w || typeof w.n !== 'string' || typeof w.c !== 'string' || typeof w.m !== 'string') return null;
        var nonce = unhex(w.n), ct = unb64(w.c), mac = unhex(w.m);
        if (!nonce || nonce.length !== 12 || !ct || !mac) return null;
        if (!same(hmac(k.mac, concat(nonce, ct)).subarray(0, 16), mac)) return null;
        var ks = keystream(k.enc, nonce, ct.length), pt = new Uint8Array(ct.length);
        for (var i = 0; i < ct.length; i++) pt[i] = ct[i] ^ ks[i];
        try { var obj = JSON.parse(fromUtf8(pt)); obj._nonce = w.n; return obj; } catch (e) { return null; }
    }

    // ─── Relay ───────────────────────────────────────────────────────
    function Relay(o) {
        this.brokers = o.brokers || [];
        this.k = keys(o.code);
        this.topic = this.k.topic;
        this.me = o.me;
        this.onMessage = o.onMessage || function() {};
        this.onStatus = o.onStatus || function() {};
        this.bi = 0;
        this.queue = [];
        this.client = null;
        this.connected = false;
        this.stopped = true;
        this.fails = 0;
        this.seen = {};                          // nonce → time (replay protection)
    }

    /** Check a received wire message: signed with our code, fresh, not a replay, not our own */
    Relay.prototype.accept = function(wire, now) {
        now = now || Date.now();
        var d = open(this.k, wire);
        if (!d || !d.from || d.from === this.me) return null;
        if (typeof d.ts !== 'number' || Math.abs(now - d.ts) > MAX_AGE_MS) return null;
        if (this.seen[d._nonce]) return null;
        this.seen[d._nonce] = now;
        for (var n in this.seen) if (now - this.seen[n] > 2 * MAX_AGE_MS) delete this.seen[n];
        delete d._nonce;
        return d;
    };

    Relay.prototype.start = function() {
        this.stopped = false;
        this._connect();
    };

    Relay.prototype._connect = function() {
        var self = this, b = this.brokers[this.bi % this.brokers.length];
        if (this.stopped || !b || typeof Paho === 'undefined') return;
        var id = this.me + '-' + hex(randomBytes(5));
        var c;
        try { c = new Paho.Client(b.host, Number(b.port), b.path || '/mqtt', id); } catch (e) { this._retry(); return; }
        this.client = c;
        this.onStatus('connecting', b.host);
        c.onConnectionLost = function() {
            if (self.client !== c) return;
            self.connected = false;
            self.onStatus('reconnecting', b.host);
            self._retry();
        };
        c.onMessageArrived = function(m) {
            var d = self.accept(m.payloadString);
            if (d) self.onMessage(d);
        };
        c.connect({
            useSSL: true, timeout: 8, keepAliveInterval: 30, cleanSession: true,
            onSuccess: function() {
                if (self.client !== c) return;
                self.connected = true;
                self.fails = 0;
                c.subscribe(self.topic, { qos: 0 });
                self.onStatus('connected', b.host);
                var q = self.queue; self.queue = [];
                q.forEach(function(p) { self._publish(p); });
            },
            onFailure: function() {
                if (self.client !== c) return;
                self.bi++;                         // try the next broker
                self._retry();
            }
        });
    };

    Relay.prototype._retry = function() {
        var self = this;
        if (this.stopped) return;
        this.fails++;
        var wait = Math.min(30000, 1000 * Math.pow(2, Math.min(this.fails, 5)));
        clearTimeout(this._t);
        this._t = setTimeout(function() { self._connect(); }, wait);
    };

    Relay.prototype._publish = function(payload) {
        try {
            var m = new Paho.Message(payload);
            m.destinationName = this.topic;
            m.qos = 0;
            this.client.send(m);
        } catch (e) { this.queue.push(payload); }
    };

    /** Encrypt, sign and send (queued until connected) */
    Relay.prototype.seal = function(obj) {
        obj.v = 2;
        obj.from = this.me;
        obj.ts = Date.now();
        return seal(this.k, obj);
    };

    Relay.prototype.send = function(obj) {
        var p = this.seal(obj);
        if (this.connected) this._publish(p);
        else { this.queue.push(p); if (this.queue.length > 20) this.queue.shift(); }
    };

    Relay.prototype.stop = function() {
        this.stopped = true;
        clearTimeout(this._t);
        var c = this.client;
        this.client = null;
        this.connected = false;
        if (c) { try { c.disconnect(); } catch (e) {} }
    };

    Relay.topicFor = function(code) { return keys(code).topic; };
    Relay.crypto = { sha256: sha256, hmac: hmac, utf8: utf8, hex: hex, keys: keys, seal: seal, open: open };

    root.Relay = Relay;
    if (typeof module !== 'undefined') module.exports = Relay;
})(typeof self !== 'undefined' ? self : this);
