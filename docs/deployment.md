# Deployment: AWS Lightsail + Tailscale

This guide runs the app on one AWS Lightsail server that family members reach
through Tailscale. The app is never exposed to the public internet: Docker
publishes it only on the server's localhost, and Tailscale Serve shares it with
devices on the tailnet. See the "Hosting" section of the
[roadmap](roadmap.md) for why this setup was chosen.

## What Runs Where

- `Dockerfile` builds the app image. It runs uvicorn on `0.0.0.0:8000` without
  `--reload`.
- `compose.yaml` starts the app with `restart: unless-stopped`, reads `.env`,
  mounts `./data` at `/app/data`, and publishes port 8000 on `127.0.0.1` only.
- `tailscale serve` proxies `https://family-apps.<tailnet>.ts.net` (tailnet
  only) to `127.0.0.1:8000`.
- `data/processed/` and `.env` are gitignored. Copy them to the server
  separately, or rebuild the data there with the ingestion and cleaning
  commands.

## 1. Secure The Accounts

1. Turn on MFA for the AWS root user (account name → Security credentials →
   Assign MFA device).
2. Create an AWS monthly cost budget, for example $20 (Billing and Cost
   Management → Budgets). Check that it has email alerts. A budget below the
   instance price alerts every month and gets ignored.
3. In the OpenAI platform, create a separate project for the server (for
   example `nfl-edge-ai-server`), set a monthly budget on it, and create an
   API key in that project. Use this key only on the server, so it can be
   capped or revoked without affecting other keys. If billing uses prepaid
   credits, limit or turn off auto-recharge.
4. Turn on MFA for the Tailscale login. That account decides which devices can
   join the tailnet.

## 2. Create The Lightsail Instance

1. Lightsail console → Create instance, in the region closest to the family
   (for example Virginia, `us-east-1`).
2. Platform **Linux/Unix**, blueprint **Operating System (OS) only → Ubuntu
   24.04 LTS** (not an "Apps + OS" blueprint).
3. Networking **Dual-stack**, not IPv6-only: GitHub does not support IPv6, so
   `git clone` fails on IPv6-only instances.
4. Plan: **2 GB RAM** ($12/month). The free months only apply to new
   customers; check the price shown.
5. Name it `family-apps` and create it. No launch script, snapshots or static
   IP are needed.
6. Connect with the terminal icon on the instance card (browser SSH). To paste
   into it, use its clipboard box in the bottom-right corner, or SSH from WSL
   instead with the default key (Account → SSH keys):
   `ssh -i LightsailDefaultKey-<region>.pem ubuntu@<public-ip>`.

Lightsail may show console notices about PHP or Linux CVEs for the blueprint
type. The OS-only blueprint has no PHP (`php -v` → command not found); the
Linux notices are covered by the updates in the next step.

## 3. Install Updates, Docker, And Tailscale

On the server:

```bash
sudo apt update && sudo apt upgrade -y
ls /var/run/reboot-required && sudo reboot   # reboot if updates need it
```

If a "Pending kernel upgrade" or "Which services should be restarted?" screen
appears during the upgrade, press Enter to accept the defaults.

```bash
# Docker Engine and the Compose plugin
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu   # log out and back in afterward
docker run --rm hello-world
docker compose version

# Tailscale, with Tailscale SSH enabled
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up --ssh
```

`tailscale up` prints a login URL. Open it and sign in with the account that
owns the tailnet. Different login providers (Google, GitHub, Microsoft) are
separate tailnets, so use the same one everywhere.

Lightsail names the OS host `ip-172-26-...`, and Tailscale uses that name.
Rename the machine so the URL and SSH commands below work:

```bash
sudo tailscale set --hostname=family-apps
tailscale status   # shows a 100.x.y.z address and family-apps
```

In the Tailscale admin console → Machines → `family-apps` → `...`, choose
**Disable key expiry** so the server does not drop off the tailnet after 180
days.

On your laptop, install Tailscale with the same account and check that
Tailscale SSH works (no key file needed):

```bash
ssh ubuntu@family-apps   # or ssh ubuntu@100.x.y.z if the name does not resolve in WSL
```

## 4. Copy The Code, Data, And Secrets

On the server, clone the repo:

```bash
git clone https://github.com/manojmathew940/nfl-edge-ai.git
```

If the repo is private, add a read-only
[deploy key](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys)
for the server and clone over SSH instead.

From your laptop, copy the processed data over Tailscale:

```bash
scp -r data/processed ubuntu@family-apps:~/nfl-edge-ai/data/
```

On the server, create `.env` with the server's OpenAI key from step 1, and
check the data arrived:

```bash
nano ~/nfl-edge-ai/.env          # OPENAI_API_KEY=sk-...
chmod 600 ~/nfl-edge-ai/.env
ls ~/nfl-edge-ai/data/processed | wc -l   # one file per dataset per season
```

`.env` needs only `OPENAI_API_KEY` (and optionally `OPENAI_LLM_MODEL`). Do not
set `NFL_AI_DEBUG_PAYLOAD` or `NFL_AI_DEBUG_PROMPT` on the server. The local
LLM settings are not needed because Lightsail has no GPU.

To rebuild the data on the server instead of copying it, start the app first
(step 5), then run the ingestion and cleaning commands from the
[README](../README.md) inside the container, for example:

```bash
docker compose exec nfl-edge-ai python -m app.data_foundation.ingestion plays 2024
docker compose exec nfl-edge-ai python -m app.data_foundation.cleaning plays 2024
```

## 5. Start The App

```bash
cd ~/nfl-edge-ai
docker compose up -d --build    # first build takes a few minutes
docker compose ps               # container is "Up"
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8000/   # 200
```

Use a GET request as above. `curl -I` sends HEAD, which the app answers with
`405 Method Not Allowed` even when it is working.

## 6. Share It On The Tailnet

```bash
sudo tailscale serve --bg 8000
tailscale serve status
```

The first run may print "Serve is not enabled on your tailnet" with a link.
Open it and enable it, or enable **HTTPS Certificates** in the admin console
→ DNS (MagicDNS must be on), then run the command again. `serve status`
should show:

```text
https://family-apps.<tailnet>.ts.net (tailnet only)
|-- / proxy http://127.0.0.1:8000
```

Open that URL from a device on the tailnet and ask a question. The first load
can take 10–30 seconds while Tailscale gets the Let's Encrypt certificate.
Certificates are published in public Certificate Transparency logs, so the
machine and tailnet names are publicly visible, though not reachable.

## 7. Close The Public Ports

In the Lightsail console → instance → **Networking** → **Firewall rules**
(IPv4 and IPv6 share one table):

1. Delete the **HTTP (80)** rule. Nothing listens there.
2. In a new terminal, confirm Tailscale SSH works: `ssh ubuntu@family-apps`.
3. Delete the **SSH (22)** rule. This disables Lightsail's browser SSH, and a
   session over the public IP disconnects.

The table is then empty, and nothing on the internet can connect to the
server. Tailscale keeps working because the server only makes outbound
connections.

## 8. Turn On Automatic Updates And Reboots

```bash
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades   # answer Yes if asked
cat /etc/apt/apt.conf.d/20auto-upgrades           # both values "1"
```

Some updates, such as the kernel, only apply after a reboot. Let the server
reboot itself when needed, at 04:00 UTC:

```bash
echo 'Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:00";' | sudo tee /etc/apt/apt.conf.d/52auto-reboot
sudo unattended-upgrade --dry-run --debug 2>&1 | tail -5
```

After a reboot, Docker restarts the app (`restart: unless-stopped`), and
Tailscale and its Serve setting come back on their own.

## 9. Share The Server With Family

Share only the server, rather than inviting family members as users of your
tailnet. A shared machine is the only device of yours they can see, so your
laptop and other devices stay out of reach.

1. Tailscale admin console → Machines → `family-apps` → `...` → **Share**, and
   create an invite for each person.
2. Each person installs the Tailscale app, signs in with their own account
   (with MFA turned on), and accepts the invite.
3. They open `https://family-apps.<tailnet>.ts.net`, using your tailnet's
   name.
4. Test from a phone on cellular data, off the home Wi-Fi.

To remove someone's access, revoke their share in the same **Share** dialog.

## Updating The App

```bash
cd ~/nfl-edge-ai
git pull
docker compose up -d --build
```

After changing `.env`, run `docker compose up -d --force-recreate`.
`docker compose restart` does not reload `.env`.

## Refreshing Data During The Season

nflverse updates the current season after each game day. Each `/ask` request
opens a new DuckDB connection over the Parquet files, so refreshed data is used
without restarting the app.

Add a weekly cron job on the server (`crontab -e`). This one runs Tuesdays at
10:00 UTC, after Monday night games. Update the season each year:

```cron
0 10 * * 2 cd /home/ubuntu/nfl-edge-ai && for d in plays player_weekly team_weekly; do docker compose exec -T nfl-edge-ai python -m app.data_foundation.ingestion $d 2026 && docker compose exec -T nfl-edge-ai python -m app.data_foundation.cleaning $d 2026; done >> /home/ubuntu/nfl-refresh.log 2>&1
```

Check `~/nfl-refresh.log` after the first run.

## Temporary Public Demo

To let someone without Tailscale open the app, for example during a meeting,
turn on Tailscale Funnel. It needs no firewall changes:

```bash
sudo tailscale funnel --bg 8000
tailscale funnel status
```

While Funnel is on, anyone with the URL can use the app and spend OpenAI
credits, because the app has no login. Turn it off right after:

```bash
sudo tailscale funnel reset      # also clears the Serve setting
sudo tailscale serve --bg 8000   # restore tailnet-only access
tailscale serve status           # (tailnet only)
```

Sharing your screen from a device on the tailnet avoids making the app public
at all.

## If Tailscale Stops Working

The Lightsail console does not depend on Tailscale:

1. Reboot the instance from the console. Tailscale starts at boot.
2. If that does not fix it, add an SSH (22) firewall rule, connect with
   browser SSH or the default key, run `sudo systemctl restart tailscaled` or
   `sudo tailscale up --ssh`, then delete the rule again.

## Adding Another App

Add a service for it to the server's Compose file, publish its port on
`127.0.0.1` with a different port number, and share it with
`sudo tailscale serve --bg --https=<port> <port>` (or a path with
`--set-path`).
