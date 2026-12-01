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
- `data/processed/` and `.env` are gitignored. Copy them to the server
  separately, or rebuild the data there with the ingestion and cleaning
  commands.

## 1. Secure The AWS Account

1. Turn on MFA for the AWS root user (IAM console → Security credentials).
2. Create a billing alert, for example at $20/month (Billing → Budgets →
   Create budget → Monthly cost budget).
3. Set a monthly spending limit on the OpenAI API key's project
   (platform.openai.com → Settings → Limits).

## 2. Create The Lightsail Instance

1. Lightsail console → Create instance.
2. Platform **Linux/Unix**, blueprint **OS Only → Ubuntu 24.04 LTS**.
3. Plan: **2 GB RAM** ($12/month, first 3 months free).
4. Name it, for example `family-apps`, and create it.
5. Connect with the browser SSH button, or download the default key pair and
   use `ssh -i <key>.pem ubuntu@<public-ip>`.

## 3. Install Docker And Tailscale

On the server:

```bash
sudo apt update && sudo apt upgrade -y

# Docker Engine and the Compose plugin
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker ubuntu   # log out and back in afterward

# Tailscale, with Tailscale SSH enabled
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up --ssh
```

`tailscale up` prints a login URL. Open it and sign in with the account that
owns the tailnet. In the Tailscale admin console (Machines), disable key
expiry for this server so it does not drop off the tailnet after 180 days.

Check both:

```bash
docker compose version
tailscale status
```

## 4. Copy The Code, Data, And Secrets

On the server, clone the repo:

```bash
git clone https://github.com/manojmathew940/nfl-edge-ai.git
```

If the repo is private, add a read-only
[deploy key](https://docs.github.com/en/authentication/connecting-to-github-with-ssh/managing-deploy-keys)
for the server and clone over SSH instead.

From your laptop, copy the processed data and `.env`. The server's Tailscale
hostname works once both machines are on the tailnet:

```bash
scp -r data/processed ubuntu@family-apps:~/nfl-edge-ai/data/
scp .env ubuntu@family-apps:~/nfl-edge-ai/.env
```

On the server, lock down `.env`:

```bash
chmod 600 ~/nfl-edge-ai/.env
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
docker compose up -d --build
docker compose logs -f          # Ctrl+C to stop following
curl -I http://127.0.0.1:8000/  # expect HTTP/1.1 200 OK
```

## 6. Share It On The Tailnet

```bash
sudo tailscale serve --bg 8000
tailscale serve status
```

The first run may ask you to enable HTTPS certificates for the tailnet; follow
the link it prints. The app is then at
`https://family-apps.<tailnet-name>.ts.net`. Only devices on the tailnet can
open it.

## 7. Close The Public Ports

In the Lightsail console → instance → Networking → IPv4 firewall:

1. Delete the **HTTP (80)** rule. Nothing listens there.
2. Confirm Tailscale SSH works from your laptop: `ssh ubuntu@family-apps`.
3. Then delete the **SSH (22)** rule, or restrict it to your own IP. Closing it
   also disables Lightsail's browser SSH button; Tailscale SSH still works.

Repeat for the IPv6 firewall if it is enabled.

## 8. Turn On Automatic Security Updates

Ubuntu usually ships with this enabled. Confirm it:

```bash
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades   # answer Yes
```

## 9. Share The Server With Family

Share only the server, rather than inviting family members as users of your
tailnet. A shared machine is the only device of yours they can see, so your
laptop and other devices stay out of reach.

1. Tailscale admin console → Machines → `family-apps` → `...` → **Share**, and
   create an invite for each person.
2. Each person installs the Tailscale app, signs in with their own account
   (with MFA turned on), and accepts the invite.
3. They open `https://family-apps.<tailnet-name>.ts.net`, using your tailnet's
   name.
4. Test from a phone on cellular data, off the home Wi-Fi.

To remove someone's access, revoke their share in the same **Share** dialog.
Protect your own Tailscale login with MFA, because that account controls which
devices join the tailnet.

## Updating The App

```bash
cd ~/nfl-edge-ai
git pull
docker compose up -d --build
```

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

## Adding Another App

Add a service for it to the server's Compose file, publish its port on
`127.0.0.1` with a different port number, and share it with
`sudo tailscale serve --bg --https=<port> <port>` (or a path with
`--set-path`).
