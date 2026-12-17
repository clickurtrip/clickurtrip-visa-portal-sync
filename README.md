# ClickUrTrip visa portal sync

Every 30 minutes, GitHub Actions opens the **dubaivisa.clickurtrip.com** "Visa Applications"
search (last 30 days) and clicks the portal's own **CSV Export** button. For each traveller in
the file, it sends the passport number and portal status to the CRM (Bubble workflow
`portal-visa-status-sync`).

The CRM then:
- always saves **Portal Status** and **Portal Synced** on the latest Visa Booking with that passport;
- changes **Visa Status** only if the portal status is listed in `status-map.json`, and only
  while the booking is Received, Doc Required, Applied, Posted or Hold by Supplier.

The script never types a password, never solves the captcha and never handles an OTP. It reuses
a login session that a person creates in their browser.

## Where it runs

The portal only accepts the saved login from the internet connection it was made on, so the job
runs on the **office Mac** as a GitHub *self-hosted runner*, using the Mac's Google Chrome.
Runs are skipped while the Mac is off or asleep and continue when it is back.

Install the runner once: repo → Settings → Actions → Runners → **New self-hosted runner** →
macOS, then run the commands GitHub shows in Terminal. At the end, run `./svc.sh install` and
`./svc.sh start` in the runner folder so it starts by itself after a restart.

## One-time setup

1. **Bubble API key**: Bubble editor → Settings → API → *Generate a new API token*.
2. **GitHub secrets**: repo → Settings → Secrets and variables → Actions → *New repository secret*:

   | Secret | Value |
   | --- | --- |
   | `BUBBLE_API_KEY` | the token from step 1 |
   | `BUBBLE_ENDPOINT` | No longer needed as a secret: the workflow uses live (`https://clickurtrip.com/api/1.1/wf/portal-visa-status-sync`). To test against version-test, add a repository **variable** `BUBBLE_ENDPOINT` with `https://clickurtrip.com/version-test/api/1.1/wf/portal-visa-status-sync`. |
   | `PORTAL_COOKIE` | see "Refreshing the portal login" below |

3. Actions tab → *Portal visa status sync* → **Run workflow** with *dry run* ticked. The run
   summary shows how many travellers were found and lists any portal statuses that have no CRM
   mapping. Add those to `status-map.json`.

## Refreshing the portal login (about once a week)

1. In Chrome, open https://dubaivisa.clickurtrip.com and log in. On the login form, choose
   **Personal Device** (no password for a week).
2. Press F12 → **Network** tab → reload the page → click the first request → **Headers** →
   *Request Headers* → copy the whole value of **Cookie**.
3. GitHub → Settings → Secrets and variables → Actions → `PORTAL_COOKIE` → *Update* → paste.

When the session expires, the scheduled run fails with **"Portal login expired"** and GitHub
emails the repo owner. Repeat the steps above.

Notes:
- Logging out in that browser ends the session, so close the tab instead.
- Use a separate Chrome profile for this if you can, so normal use doesn't log it out.

## Status mapping

`status-map.json` maps the portal status (lowercase) to the CRM Visa Status option's display
name, for example `"imm sent": "Applied"`. Statuses not listed are saved only as Portal Status.

## Local run

```bash
npm install && npx playwright install chromium
```

```bash
PORTAL_COOKIE='9W=...' DRY_RUN=true node sync.js
```

Exit codes: 2 = login expired, 3 = CSV export or columns not found, 4 = missing settings.
