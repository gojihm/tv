/**
 * relay.js — Phone ⇄ TV messages over MQTT (public broker, secure WebSocket)
 *
 * Shared by the TV app (js/relay.js) and the phone page (phone/relay.js) —
 * the two copies must stay identical (tests/run.js checks this).
 *
 * Uses Eclipse Paho (paho-mqtt.min.js). Both sides join one topic named
 * after the 6-character code on the TV; each ignores its own messages.
 * If a broker can't be reached, the next one in the list is tried.
 *
 *   var r = new Relay({ brokers: [...], topic: 'tuiptv/remote/abc123', me: 'tv',
 *                       onMessage: function(msg) {}, onStatus: function(state, host) {} });
 *   r.start();  r.send({ t: 'key', k: 'up' });  r.stop();
 */
(function(root) {
    function Relay(o) {
        this.brokers = o.brokers || [];
        this.topic = o.topic;
        this.me = o.me;
        this.onMessage = o.onMessage || function() {};
        this.onStatus = o.onStatus || function() {};
        this.bi = 0;
        this.queue = [];
        this.client = null;
        this.connected = false;
        this.stopped = true;
        this.fails = 0;
    }

    Relay.prototype.start = function() {
        this.stopped = false;
        this._connect();
    };

    Relay.prototype._connect = function() {
        var self = this, b = this.brokers[this.bi % this.brokers.length];
        if (this.stopped || !b || typeof Paho === 'undefined') return;
        var id = this.me + '-' + Math.random().toString(36).slice(2, 10);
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
            var d;
            try { d = JSON.parse(m.payloadString); } catch (e) { return; }
            if (d && d.from && d.from !== self.me) self.onMessage(d);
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

    Relay.prototype.send = function(obj) {
        obj.v = 1;
        obj.from = this.me;
        var p = JSON.stringify(obj);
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

    root.Relay = Relay;
    if (typeof module !== 'undefined') module.exports = Relay;
})(typeof self !== 'undefined' ? self : this);
