# Phone remote page

`index.html` is the page your phone opens to type or speak searches for the TV.
It's a single static file (no libraries, no tracking).

**Edit it only in the private repo `gojihm/tuiptv` (folder `phone/`).** On every push to `main`
that changes `phone/`, a GitHub Action (`.github/workflows/publish-phone.yml`) copies this folder
to the public repo `gojihm/tv`, served by GitHub Pages at https://gojihm.github.io/tv/.
Changes made directly in `gojihm/tv` are overwritten.

How it works: phone → public MQTT broker (open-source EMQX, HiveMQ as backup; secure WebSocket via Eclipse Paho) → TV.
The page is a full remote (D-pad, OK, Back, Home, media, channel, colour and number keys) plus typing and voice.
Everything comes from the 16-character code on the TV's Search screen: the MQTT topic is a one-way hash of it,
and every message is encrypted and signed with keys derived from it (`relay.js`), so the public broker sees nothing usable.
The QR code puts that code in the link's `#fragment`, which is never sent to the web host.

The TV app's `CONFIG.REMOTE.PAGE_URL` (in `js/config.js`) points to that address.

Voice uses the phone browser's own speech recognition (Chrome on Android, Safari on iPhone).
Where it's missing, the page suggests the keyboard's dictation key.

To self-host the relay, run an MQTT broker with WebSocket support (Mosquitto, EMQX) and change the
broker list in both `js/config.js` (`REMOTE.BROKERS`) and `index.html` (`BROKERS`). `relay.js` here must stay
identical to `js/relay.js` (the tests check it).
