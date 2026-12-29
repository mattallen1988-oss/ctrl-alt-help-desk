# Getting Started

Verified on Ubuntu 24.04 LTS with Docker 29 and Docker Compose v5. Any Linux host with Docker Engine and Compose v2 should work.

## Option 1: Docker with GitHub (recommended)

1. Install Docker and git:
   ```bash
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker $USER
   sudo apt install -y git
   ```
   Log out and back in afterward.
2. Clone the repository:
   ```bash
   sudo mkdir -p /opt/it-helpdesk && sudo chown $USER /opt/it-helpdesk
   git clone https://github.com/mattallen1988-oss/ctrl-alt-help-desk.git /opt/it-helpdesk
   cd /opt/it-helpdesk
   ```
   For a private repository, add a read-only deploy key first (Repository Settings, Deploy keys) and clone with the SSH address.
3. Create your settings file:
   ```bash
   cp .env.example .env
   nano .env
   ```
   Set `TZ`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` (10 or more characters) and `PUBLIC_URL`.
4. Create the data folder and give it to the container user:
   ```bash
   mkdir -p data && sudo chown 1000:1000 data
   ```
5. Build and start:
   ```bash
   docker compose up -d --build
   docker compose logs -f
   ```
6. Check it is running:
   ```bash
   curl http://127.0.0.1:5000/api/health
   ```
7. Sign in at your `PUBLIC_URL` with the admin email and password from `.env`.

## Update later

```bash
cd /opt/it-helpdesk && git pull && docker compose up -d --build
```

## HTTPS

Put Caddy or nginx in front so passwords never cross the network in clear text, and so Teams can call the server. Example files are in the `deploy` folder.

```bash
sudo apt install -y caddy
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo nano /etc/caddy/Caddyfile     # change helpdesk.example.org to your hostname
sudo systemctl reload caddy
```

## Option 2: systemd without Docker

See "Install without Docker (systemd)" in the [README](https://github.com/mattallen1988-oss/ctrl-alt-help-desk#install-without-docker-systemd).

## First 15 minutes

1. Sign in and change the admin password under **Account**.
2. Turn on MFA for your own account, then require it for all agents under **Settings > Security**.
3. Review **Settings > General** for the help desk name, logo, categories and departments.
4. Add your agents under **Agents** and put them on support teams under **Settings > Support teams**.
5. Connect Snipe-IT and Teams. See [Integrations](Integrations).
