# Pomodoro Timer (web app)

A Pomodoro timer that you can install on an iPhone, a phone, or a laptop.
A Pomodoro timer splits work into timed blocks, with short breaks and longer rests between them.

This is a PWA (Progressive Web App). A PWA is a website that you can install like an app. It works offline after the first visit.

The colors are inspired by the Northern Plains: red ochre, yellow ochre, sky blue, prairie sage, night, and bone.

## Features
- Enter the total hours, the work length, the short break, the rest length, and the number of work blocks before a rest.
- **Generate Plan** makes a list of blocks. The current block is marked.
- A large ring shows the progress of the current block. A small ring shows the progress of the whole plan.
- **Start / Pause**, **Reset** (restarts the current block), and **Skip Session**.
- At the end of a block, the alarm plays again and again until you tap **Next Session** or **Reset**.
- The **Sound** switch turns the alarm off. Then the app only shows "Session Ended!" at the end of a block.
- The app shows the expected end time of the plan, in 24-hour time.
- Two one-tap plans: **Writing** and **Coding**. See "Presets" below.
- A verse shows for each block type (Work, Break, Rest).
- Light and dark modes. The theme button cycles through Auto, Light, and Dark.
- The app saves its state on the device. After a reload, it continues where it was.

## Presets
- The Plan card has two one-tap plans: **Writing** and **Coding**.
- Tap one. The app fills the fields and makes the plan. Then tap **Start**.
- Starting values:
  - Writing: 3 hours, work 25, short break 5, rest 20, rest after every 3 work blocks.
  - Coding: 3 hours, work 50, short break 10, rest 20, rest after every 3 work blocks.
- To change a preset:
  1. Open the settings and type the new values.
  2. Under **Generate Plan**, tap **Save these values as: Writing** (or **Coding**).
- The presets are saved on the device. Each device has its own copy.

## Notifications
- Turn on **Notify**. You get a notification when each block ends, also when the phone is locked or the app is closed.
- On iPhone, this works only in the installed app (Add to Home Screen), iOS 16.4 or later.
- The notification uses the normal iPhone sound, one time. It is not the looping alarm.
- How it works:
  1. When a block starts, the app tells the push server: "send a notification in N minutes".
  2. When the block stops early (Pause, Reset, Skip, a new plan), the app cancels or replaces it.
  3. At the time, the server sends an encrypted message through Apple's (or Google's) push service.
- The push server is a Cloudflare Worker in `worker/`. GitHub Actions deploys it (`.github/workflows/deploy-worker.yml`) when `worker/` changes.
- The server stores only the pending notification for each device, under a random id. There are no accounts.
- Daily limits (reset at 00:00 UTC): 250 requests per IP address and 1,000 in total. When a limit is reached, the app shows "Daily notification limit reached" and the time it starts again. The timer and the alarm still work.
- Settings:
  - `push-config.js`: the server address and the public key.
  - `worker/wrangler.toml`: the public key, the allowed web site, and the limits.
  - The private key is only a GitHub secret and a Cloudflare secret. Never put it in a file in the repo.

## Limits on iPhone
- A web app cannot play sound while the iPhone is locked or the app is closed. Apple does not allow it.
- The timer still keeps the correct time. When you open the app again, it shows "Session Ended!" and plays the alarm.
- To hear the alarm, keep the app open and turn on **Keep screen on**. This uses more battery.
- The first tap in the app lets it play sound. iPhone blocks sound until you tap.
- The alarm plays even when the iPhone is on silent. It pauses your music and shows in the media player. Start your music again after the alarm.

## Install
### iPhone
1. Open the app address in **Safari**.
2. Tap the **Share** button.
3. Tap **Add to Home Screen**.
4. Open the app from the new icon on the Home Screen.

### Laptop (Chrome or Edge)
1. Open the app address.
2. Click the install icon at the right side of the address bar. Or open the menu and pick **Install Pomodoro Timer**.

## Run it on your PC
The app needs a web server. It does not work when you open `index.html` as a file.
1. Open a terminal in this folder.
2. Run `python -m http.server 8000`.
3. Open `http://localhost:8000` in a browser.

## Deploy to GitHub Pages
1. Push this folder to a GitHub repo (for example `pomodoro`).
2. On GitHub, open the repo **Settings** → **Pages**.
3. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
4. Set the branch to `main` and the folder to `/ (root)`. Click **Save**.
5. After about a minute, the app is at `https://<user>.github.io/pomodoro/`.

## Change the app
- **Verses**: edit `verses.js`. Each type (`Work`, `Break`, `Rest`) has a list. Add an item with `text` and `ref`. If a type has more than one verse, they take turns, one per block.
- **After each change**, open `sw.js` and change `VERSION` (for example from `"v1"` to `"v2"`). This makes installed copies get the new files.
- **Colors**: edit the variables at the top of `styles.css`.

## Files
- `index.html`: the page.
- `styles.css`: colors and layout.
- `app.js`: the screen, saving, the alarm, "Keep screen on", and notifications.
- `logic.js`: the plan and timer rules. It has no browser code, so tests can run it.
- `verses.js`: the verses.
- `sw.js`: the service worker. It keeps a copy of the app for offline use.
- `manifest.webmanifest`: the app name, icons, and colors for install.
- `icons/`: app icons.
- `push-config.js`: the push server address and public key.
- `worker/`: the push server (Cloudflare Worker), with its own tests (`cd worker && npm test`).
- `.github/workflows/deploy-worker.yml`: deploys `worker/` to Cloudflare.
- `tests/`: unit tests.

## Tests
- Unit tests need Node.js 22 or newer. Run `npm test`.
- The plan rules are the same as `calculate_pomodoro_schedule()` in the old Python app (`pomo.py`).
