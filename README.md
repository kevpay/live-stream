# Private live stream

A small self-hosted live stream for a private event, such as a school concert, where the audience is a closed group (for example the pupils' families). Free software only:

```
iPhone --USB--> Mac (OBS) --SRT (UDP 8890, AES) ----------> VPS: MediaMTX --HLS--> Caddy --HTTPS--> viewers' browsers
                    |     \--RTMPS (TCP 443, TLS) --> Caddy --RTMP--/
                    |
                    +--> local MKV recording
```

- **OBS** sends the stream to the server in one of two ways (see "Choosing the upload path"). Either way it needs the publish user name and password.
  - **SRT** over UDP 8890, encrypted with a passphrase. This is the preferred way.
  - **RTMPS** over TCP 443, encrypted with TLS. Use it on networks that block UDP.
- **MediaMTX** turns it into HLS and holds only the last few seconds in memory.
- **Caddy** serves the viewer page and the video over HTTPS, with an automatic Let's Encrypt certificate.
- Viewers open one unguessable link: `https://DOMAIN/<token>/`. A privacy page is at `/<token>/privacy/`. Every other address returns 404.

Pinned versions: MediaMTX 1.22.1, Caddy 2.11.9 with caddy-l4 v0.1.3 (built locally from `caddy/Dockerfile`), hls.js 1.7.4.

| Path | What it is |
| --- | --- |
| `compose.yaml` | The two services (mediamtx, caddy) |
| `compose.local.yaml` | Override for testing on a laptop: plain HTTP on `http://localhost:8080` |
| `mediamtx/mediamtx.yml` | MediaMTX config: SRT in, HLS out, everything else off |
| `caddy/Caddyfile` | HTTPS, viewer page, proxy to MediaMTX, RTMPS ingest routing, 404 for everything else |
| `caddy/Dockerfile` | Builds Caddy with the layer4 module (needed for RTMPS on port 443) |
| `www/` | Viewer page `index.html`, privacy page `privacy.html`, shared `partials/`, `assets/` (JS, CSS, hls.js), neutral default `theme/`, `robots.txt` |
| `branding/` | This deployment's logo, colours and fonts. Gitignored except its README (see "Branding") |
| `scripts/generate-env.sh` | Creates `.env` with random secrets and prints the viewer URL and the OBS URL |
| `scripts/show-urls.sh` | Prints the viewer URL and the OBS URL again from `.env` |
| `deploy/` | Optional pull-based auto-redeploy: script, systemd units, installer, pause/resume (see "Auto-redeploy") |
| `test/publish-test-pattern.sh` | Sends a test picture and tone over SRT, the same way OBS does (needs only Docker) |
| `.env.example` | Lists every setting |
| `LICENSE` | MIT for this code. hls.js keeps its own licence (Apache 2.0) |

---

## 1. Deploy on a fresh Hetzner VPS

1. **Create the server.** In the Hetzner Cloud Console, create a server with:
   - Location: Falkenstein or Nuremberg (Germany).
   - Image: Ubuntu 24.04.
   - Type: CX22 or CAX11 (ARM) is enough. The bottleneck is bandwidth, not CPU (see "Capacity" below).
   - Your SSH key.
2. **Firewall.** Create a Hetzner Cloud Firewall and attach it to the server. Inbound rules:
   - TCP 22 (SSH; restrict it to your own IP if you can)
   - TCP 80 and TCP 443 (HTTPS and RTMPS uploads, plus HTTP for the certificate check and the redirect)
   - UDP 443 (HTTP/3, optional)
   - UDP 8890 (SRT from OBS)

   Use the Hetzner firewall rather than `ufw`: Docker's published ports bypass `ufw` rules.
3. **DNS.** Create two `A` records pointing to the server's IPv4 address:
   - the viewer hostname, for example `stream.example.org`;
   - the upload hostname for RTMPS, `ingest.stream.example.org`, or whatever you set as `INGEST_HOST`.

   Wait until `dig +short` returns the address for both. Caddy requests a certificate for each name on start, and repeated failures count against Let's Encrypt's rate limits.
4. **Install Docker** on the server, from Docker's official apt repository (see docs.docker.com, "Install Docker Engine on Ubuntu"):
   ```sh
   apt-get update && apt-get install -y ca-certificates curl
   install -m 0755 -d /etc/apt/keyrings
   curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
   echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" > /etc/apt/sources.list.d/docker.list
   apt-get update && apt-get install -y docker-ce docker-ce-cli containerd.io docker-compose-plugin
   ```
5. **Copy this folder** to the server, from the Mac, including your `branding/` folder if you have one:
   ```sh
   rsync -av --exclude .env ./ root@stream.example.org:/opt/live-stream/
   ```
6. **Create the secrets** on the server:
   ```sh
   cd /opt/live-stream
   scripts/generate-env.sh stream.example.org "Winter Concert 2026"
   ```
   The script prints:
   - the **viewer URL**, which you share with parents;
   - the **OBS server URL**, which you keep private.

   Then fill in the optional settings at the end of `.env` (organisation name, privacy contact, source link; see `.env.example`).

   To print the URLs again later, run `scripts/show-urls.sh`. To start over with a new link and new OBS settings, run `scripts/generate-env.sh --force ...`. This also empties the optional settings.
7. **Start the stack:**
   ```sh
   docker compose up -d
   docker compose logs -f caddy     # wait for "certificate obtained successfully", then Ctrl-C
   ```
8. **Check it.** Open the viewer URL. It should say "The stream has not started yet". Then send a test picture, either from OBS or from the server itself:
   ```sh
   test/publish-test-pattern.sh host.docker.internal 60
   ```
   Within about 10 seconds the page starts playing colour bars with a tone. When the test ends, it shows "The stream was interrupted".

**Changing the domain** (for example from a temporary `<ip>.sslip.io` name to the real one): point the new DNS name, and `ingest.<new name>`, at the server, change `DOMAIN=` in `.env`, and run `docker compose up -d`. Caddy gets a certificate for the new name. The token and OBS credentials stay the same. In OBS, replace the host part of the server URL (`scripts/show-urls.sh` prints the new one), and share the new viewer link.

After the event, run `docker compose down`. Nothing about the stream remains on the server. If you no longer need the server, delete it.

**Testing on a Mac before deploying** (needs Docker only):
```sh
scripts/generate-env.sh localhost "Test"
docker compose -f compose.yaml -f compose.local.yaml up -d
test/publish-test-pattern.sh            # in a second terminal
# open http://localhost:8080/<STREAM_TOKEN>/
```

---

## 2. OBS on the Mac (iPhone over USB)

Requirements:
- OBS Studio 30 or newer.
- iPhone on iOS 17 or newer.
- The iPhone and the Mac signed in to the same Apple ID, with Wi-Fi and Bluetooth turned on for both. Continuity Camera needs this even when the phone is connected by cable.

### Camera and sound

1. Connect the iPhone to the Mac with a USB cable. Mount it in landscape on a tripod, unlocked and near the Mac. Use the same cable to keep it charging.
2. In OBS, under **Sources**, click **+** and choose **Video Capture Device**. Select the iPhone from the **Device** list; it appears through Continuity Camera. Untick **Use preset** and choose **1920x1080** at **30** fps if offered. OBS scales it down to 720p for the stream (see Settings > Video).
3. For sound, click **+** again and choose **Audio Input Capture**. Pick the **iPhone microphone**, or a better USB microphone if you have one. Under **Audio Mixer**, check that the level moves.
4. **Optional second camera** (for example the Mac's own camera or a USB webcam):
   - Add a second scene with its own Video Capture Device.
   - Switch between scenes during the event. **Studio Mode** lets you preview a scene before it goes live.
   - Only one iPhone at a time can be a Continuity Camera.
5. **Optional holding slide:** add a scene with an **Image** source, such as a logo and "Starting soon". Show it before the event begins.

### Settings

**Settings > Stream**
- Service: **Custom...**
- Server: paste one of the two upload settings that `scripts/show-urls.sh` prints (see "Choosing the upload path").
- **SRT** (option 1). The URL looks like this:
  ```
  srt://stream.example.org:8890?streamid=publish:<TOKEN>:<USER>:<PASS>&passphrase=<PASSPHRASE>&pbkeylen=32&latency=500000&pkt_size=1316
  ```
  - `streamid` tells the server to publish to `<TOKEN>` with that user and password.
  - `passphrase` and `pbkeylen=32` turn on AES-256 encryption.
  - `latency` is in microseconds; 500 ms gives room for retransmissions.
- **RTMPS** (option 2). The URL looks like this:
  ```
  rtmps://ingest.stream.example.org:443/<TOKEN>?user=<USER>&pass=<PASS>
  ```
  The user name and password must be in the Server field, as shown. If you put `?user=...` in the Stream Key field instead, the server sees the wrong stream name and refuses it.
- Stream Key: leave **empty** in both cases.

### Choosing the upload path

| | SRT (UDP 8890) | RTMPS (TCP 443) |
| --- | --- | --- |
| Works on | Most home, office and mobile networks | Also on networks that only let web traffic out (many schools and companies) |
| Weak or lossy link | Copes well: retransmits within the 500 ms latency budget | Copes worse: one lost packet holds up everything behind it (TCP), so the stream stutters or OBS drops frames |
| Encryption | AES-256 with the SRT passphrase | TLS, like HTTPS |

- **Test from the venue's network the day before.** If OBS cannot connect with SRT, the network probably blocks outbound UDP. Use RTMPS instead.
- **With RTMPS, keep the bitrate modest** (2500 Kbps or less) and prefer a wired connection.
- **A phone hotspot** usually allows SRT.

**Settings > Output**, with Output Mode set to **Advanced**:
- Streaming tab:
  - Video Encoder: **Apple VT H264 Hardware Encoder**
  - Rate Control: **CBR**
  - Bitrate: **2500 Kbps** (right for 1280x720 at 30 fps)
  - Keyframe Interval: **2 s**. Do not leave it at 0 (auto). **This setting drives the delay viewers see** (see "Delay" below).
  - Profile: **high** (or main)
- Audio tab: Track 1 bitrate **160** (AAC).
- Recording tab:
  - Type: Standard
  - Recording Format: **Matroska Video (.mkv)**. MKV stays readable if OBS or the Mac crashes. Afterwards, use **File > Remux Recordings** to get an MP4.
  - Video Encoder: **(Use stream encoder)**
  - Recording Path: a folder with enough space. One hour at these settings is about 1.2 GB.
  - With "(Use stream encoder)" the recording is 720p, like the stream, and costs the Mac no extra work. For a 1080p recording instead: set the Output resolution below to 1920x1080, tick **Rescale Output** at 1280x720 in the Streaming tab, and pick **Apple VT H264 Hardware Encoder** in the Recording tab with its own bitrate (for example 8000 Kbps). The Mac then encodes twice.

**Settings > Audio**: Sample Rate **48 kHz**.

**Settings > Video**: Base (Canvas) Resolution **1920x1080**, Output (Scaled) Resolution **1280x720**, Downscale Filter **Lanczos**, FPS **30**.

**Settings > Advanced**
- Recording: tick **Automatically record when streaming**, and also tick **Keep recording when stream stops**. One click on **Start Streaming** then also starts the local recording.
- Stream Delay: off.
- Automatically Reconnect: on, Retry Delay 2 s, Maximum Retries 100.

### Going live

Click **Start Streaming**. Recording starts with it. Then:
- Watch the green square and the **Stats** dock (**Docks > Stats**): dropped frames should stay at 0.
- Open the viewer link on your own phone. Viewers see the picture about 6 to 9 seconds behind real time.

### Delay

The server cuts the stream into segments at keyframes. Players stay about 3 segments behind the newest one, so the delay is roughly 3 to 4 times the keyframe interval:

| Keyframe interval in OBS | Segment length | Typical delay |
| --- | --- | --- |
| 2 s (recommended) | 2 s | about 6 to 9 s |
| 4 s | 4 s | about 10 to 16 s |
| 8 s (OBS "auto" with some encoders) | 8 s | about 17 to 30 s |

The lower figures are for most browsers (hls.js). The higher ones are for Safari and iPhones, which keep a slightly larger buffer.

After a network hiccup, players fall further behind. The viewer page then brings them back without a visible jump: hls.js plays up to 10% faster, and Safari or iPhone up to 15% faster, until they are back near live. After a long interruption (more than about 8 s behind), Safari jumps back to live.

**Measuring the delay on a phone:** add `?debug=1` to the viewer link, for example `https://<DOMAIN>/<token>/?debug=1`. A small panel under the video then shows:
- the playback path (native HLS on Safari and iPhone, hls.js elsewhere);
- how many seconds the picture is behind live. This is measured from the time the server received each frame; add about 1 s for OBS and the upload.

The panel exists only on that one screen. It sets no cookie and sends nothing to the server. Normal viewers never see it.

Shorter than 2 s does not help much: viewers on weak connections need a few seconds of buffer. This setup uses standard HLS. Low-latency HLS would cut the delay further but is not enabled.

You can check from any browser which segment length the server is producing: open `https://<DOMAIN>/<token>/video1_stream.m3u8`. `#EXT-X-TARGETDURATION:2` means 2-second segments. The file may be named differently; it is listed in `index.m3u8`.

---

## 3. Pre-event checklist

**The day before**
- [ ] Server running (`docker compose ps`). The viewer link shows "The stream has not started yet".
- [ ] Full test from the venue, on the network you will use: OBS streaming for 5 minutes, watched on a phone over **mobile data**, sound checked. Try SRT first. If it cannot connect, use RTMPS (see "Choosing the upload path"), and note which one works.
- [ ] Upload speed at the venue is at least 6 Mbit/s and stable (the stream uses about 2.7 Mbit/s plus SRT retransmissions). Wired Ethernet is better than Wi-Fi. If the upload is weaker, lower the bitrate to 1500 Kbps.
- [ ] The school has confirmed which pupils must not appear on camera, and the framing avoids them.
- [ ] The viewer link is shared only through the school's closed channel (not social media), with a short "please do not forward or record" note.

**On the day**
- [ ] Mac on mains power. Sleep is prevented: run `caffeinate -dimsu` in Terminal, or set Battery > Options. Focus / Do Not Disturb is on. Other apps are closed.
- [ ] iPhone charging over the USB cable, Focus on (no calls), Wi-Fi and Bluetooth on, landscape and on a tripod.
- [ ] At least 5 GB free on the Mac for the recording.
- [ ] Start streaming 10 to 15 minutes early with the holding slide. Check the page on a phone.
- [ ] During the event, watch dropped frames in OBS. If the stream drops, OBS reconnects and the viewer page resumes by itself.

**After**
- [ ] Stop streaming. Recording stops too, unless you chose to keep it running.
- [ ] On the server, run `docker compose down`, or delete the server.
- [ ] Remux the MKV and store or delete it according to the school's policy.

---

## 4. Data protection: what the server keeps

**Video**
- MediaMTX holds the last 7 segments (about 14 seconds with 2-second keyframes) of the live stream **in memory only** while it is live.
- Nothing is written to disk. Recording is off, `hlsDirectory` is empty, and the MediaMTX container's file system is read-only.
- When the stream stops, the segments are dropped.
- The only recording is the one OBS makes on the Mac.

**Encryption in transit**
- OBS to server over SRT: AES-256. The server refuses publishers without the right passphrase, and also refuses unencrypted ones.
- OBS to server over RTMPS: TLS, terminated by Caddy on port 443 with a Let's Encrypt certificate for the ingest hostname. Inside the server, Caddy passes plain RTMP to MediaMTX over Docker's internal network. RTMP port 1935 is not published.
- Server to viewers: HTTPS (TLS) with a Let's Encrypt certificate.
- Caddy to MediaMTX: plain HTTP, but only inside the server, over Docker's internal network. MediaMTX's HLS port is not reachable from outside.

**Who can publish and watch**
- Publishing needs the user name, the password and the passphrase. All three are random, and they are stored only in `.env` on the server and in OBS.
- Anyone who has the viewer link can watch. Nobody can read the stream over SRT or RTMP.

**Viewer IP addresses are not logged**
- Caddy has no access log configured. It writes only its own warnings and errors, such as certificate renewal.
- The layer4 module that routes RTMPS on port 443 would log aborted connections together with the client's IP address. Its log output is switched off entirely in the Caddyfile.
- RTMPS publishers appear in MediaMTX's log with Caddy's internal container address, not their own.
- Viewers never connect to MediaMTX directly. Caddy strips `X-Forwarded-For`, and MediaMTX treats Caddy as a "CDN": one shared session, no per-viewer state.
- The only IP that MediaMTX's log can contain is the address that publishes or tries to publish (the venue's internet connection).
- Docker log files are capped at 2 × 5 MB per container and are deleted with `docker compose down`.

**No cookies, no tracking, no third parties**
- The viewer page sets no cookies and uses no local storage.
- It loads nothing from other sites: hls.js and any theme files (logo, fonts) are served from this server. A Content-Security-Policy header enforces same-origin loading on both the viewer page and the privacy page.
- The footer links (privacy page, and the source code if `SOURCE_URL` is set) are plain links. `Referrer-Policy: no-referrer` stops the secret link from being sent to the source-code site when someone follows it.
- Pages carry `X-Robots-Tag: noindex, nofollow` and `Referrer-Policy: no-referrer`, and `robots.txt` disallows everything.

**What remains on the server**
- The Let's Encrypt certificate and ACME account key, in the `caddy_data` Docker volume.
- `.env` with the secrets.
- The Docker logs described above, until the containers are removed.

**Hosting provider**
- Hetzner (Germany) hosts the server and acts as a processor. Hetzner offers a data processing agreement in its console; the school or the operator should conclude it.

**Limits of the technical measures**
- Anyone with the link can watch, and anyone can screen-record what they see.
- If the link leaks, run `scripts/generate-env.sh --force DOMAIN` and then `docker compose up -d`. This creates a new link and a new OBS URL, and the old link stops working.

---

## Branding

The repository ships a neutral look: dark grey header, blue accent, system fonts, and the organisation name (or the page title) as a text wordmark. A deployment brands it without changing any code:

- **Texts**, in `.env`:
  - `PAGE_TITLE`: page heading and browser tab title.
  - `ORG_NAME`: organisation name in the header.
- **Logo, colours, fonts**, in the gitignored `branding/` folder (see `branding/README.md`):
  - `branding/logo.png`: shown in the header and used as the favicon.
  - `branding/theme.css`: overrides the CSS variables, for example:
    ```css
    :root { --brand: #003366; --accent: #be252b; --text: #525252; --font: "Poppins", system-ui, sans-serif; }
    ```
    It may add `@font-face` rules for fonts placed in `branding/`. Self-host them; do not link font services. Use only fonts whose licence allows it, such as SIL OFL fonts.
- Caddy serves `branding/` files in place of the defaults in `www/theme/`. Changes apply on the next page load; no restart is needed.

Keep `branding/` out of public repositories: a logo is usually the organisation's trademark, not something to publish under the MIT licence.

## Privacy page

`/<token>/privacy/` is linked from the footer of the viewer page. It describes in plain language what this system does:
- relay only, no recording or storage on the server;
- no cookies, analytics or third-party resources;
- IP addresses processed but not logged;
- encrypted upload and delivery;
- the recording is kept by the organiser;
- the link is private.

It is filled in from `.env`:
- `PRIVACY_CONTROLLER`: who is responsible. If empty, the page says "the organiser".
- `PRIVACY_CONTACT`: an email address or an `https://` URL. If empty, viewers are asked to contact whoever shared the link.
- `PRIVACY_POLICY_URL`: the organisation's own privacy policy. Optional.
- `SERVER_LOCATION`: where the server is, for example `hosted by Hetzner in Germany`.

The page makes no legal statements: no legal basis, no retention periods, no list of rights. Those belong in the organisation's own policy. **The controller should review the text** (`www/privacy.html`) before using it, and adjust it if their setup differs. For example, it is only accurate if the server runs this configuration unchanged.

A footer "Source code" link appears when `SOURCE_URL` is set to an `http(s)://` URL.

## Auto-redeploy (optional)

The server can follow the public repository's `main` branch by itself. A systemd timer runs `deploy/auto-update.sh` about once a minute. On each run, the script:
- fetches `origin/main` over HTTPS, anonymously;
- does nothing if there is no new commit;
- otherwise fast-forwards and runs `docker compose up -d`. If `compose.yaml`, `caddy/` or `mediamtx/` changed, it first builds the local Caddy image (the old containers keep running meanwhile) and then recreates the containers.
- If a deploy fails, for example on an image build error, the next run tries the same deploy again. The last successfully deployed commit is recorded in `/var/lib/live-stream/deployed-rev`.
- When you change `caddy/Dockerfile`, also bump the Caddy image tag in `compose.yaml`, so that servers build the new image.

**Safety rules built into the script.** Every refusal or skip is logged.
- **Never interrupts a live event.** If a stream is being published, the script skips and retries on the next run. It checks the stream from inside the Caddy container, over the internal Docker network: no port, endpoint or log line with an IP is added.
- **Fast-forward only.** It does nothing if the checkout is on another branch, has local changes to tracked files, or has diverged from `origin/main`.
- **Never touches `.env` or `branding/`.** It refuses an update that would overwrite an untracked or ignored local file. Git would otherwise silently replace ignored files.
- **Can be paused.** A pause file disables it, and the pause survives reboots.

> **Warning:** whoever can push to `main` controls the server. Protect `main` on GitHub: require pull requests and reviews, and allow no force-pushes. Keep the list of people with write access short. Pause auto-redeploy on event days.

**Commands on the server:**
```sh
deploy/auto-update-ctl.sh pause     # e.g. the day before an event
deploy/auto-update-ctl.sh resume
deploy/auto-update-ctl.sh status    # paused?, next run, last 20 log lines
deploy/auto-update-ctl.sh run       # check now
journalctl -u live-stream-update.service -f   # follow the log
```

**Enabling it.** `/opt/live-stream` must be a git clone of the public repository:
1. Back up the server's local files:
   ```sh
   cp -a /opt/live-stream/.env /opt/live-stream/branding /root/
   ```
2. Replace the directory with a clone, then restore the local files:
   ```sh
   cd /opt && docker compose -f live-stream/compose.yaml down
   mv live-stream live-stream.old
   git clone https://github.com/<owner>/<repo>.git live-stream
   cp -a /root/.env live-stream/ && cp -a /root/branding/. live-stream/branding/
   ```
3. Restart the stack:
   ```sh
   cd live-stream && docker compose up -d
   ```
4. Enable the timer:
   ```sh
   deploy/install-auto-update.sh
   ```
5. Check it after a minute:
   ```sh
   deploy/auto-update-ctl.sh status
   ```
   Once all is well, remove `live-stream.old`.

## Capacity

- **No quality ladder.** Every viewer receives the same single stream of about 2.7 Mbit/s (720p, 2500 Kbps video and 160 Kbps audio, plus a little container overhead). Viewers on a weak connection buffer, and the page keeps retrying.
- **Server bandwidth sets the viewer limit.** 50 viewers need about 140 Mbit/s of upload from the VPS; 150 viewers need about 420 Mbit/s; 300 viewers need about 840 Mbit/s.
- **Hetzner limits.** Hetzner cloud servers include 20 TB of traffic per month. Sustained bandwidth per server is shared and not guaranteed.
- **For a large audience:**
  - lower the OBS bitrate (for example 1500 Kbps), or
  - load-test the server beforehand.
