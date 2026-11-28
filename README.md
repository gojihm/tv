# Phone remote page

`index.html` is the page your phone opens to type or speak searches for the TV.
It's a single static file (no libraries, no tracking).

**Edit it only in the private repo `gojihm/tuiptv` (folder `phone/`).** On every push to `main`
that changes `phone/`, a GitHub Action (`.github/workflows/publish-phone.yml`) copies this folder
to the public repo `gojihm/tv`, served by GitHub Pages at https://gojihm.github.io/tv/.
Changes made directly in `gojihm/tv` are overwritten.

How it works: phone → [ntfy.sh](https://ntfy.sh) (open-source relay) → TV.
The channel name comes from the 6-character code on the TV's Search screen.
The QR code puts that code in the link's `#fragment`, which is never sent to the web host.

The TV app's `CONFIG.REMOTE.PAGE_URL` (in `js/config.js`) points to that address.

Voice uses the phone browser's own speech recognition (Chrome on Android, Safari on iPhone).
Where it's missing, the page suggests the keyboard's dictation key.

To self-host the relay instead of ntfy.sh, run ntfy on your own server and change `RELAY`
in both `js/config.js` and this page.
