# Run LetsMeet 24/7 on Google Cloud (free tier)

Google Cloud's free tier includes one small always-on VM (`e2-micro`: 2 shared vCPUs, 1 GB RAM) and a
30 GB disk. That is enough for LetsMeet: the bot runs non-stop and its SQLite file stays on the disk.
It uses long polling, so the VM needs no open ports and no domain.

Free-tier rules change, so check [Google Cloud's free tier page](https://docs.cloud.google.com/free)
before you start.

## 1. Create the Google Cloud account and project

1. Go to [console.cloud.google.com](https://console.cloud.google.com) and sign in.
2. Start the free trial. It asks for a card to check you're a real person. You get $300 of credit for 90 days,
   and the `e2-micro` VM stays free after the trial ends.
3. Create a project, for example `letsmeet`.
4. **Set a budget alert** so a wrong setting can't surprise you: **Billing → Budgets & alerts → Create budget**,
   amount **$1**, keep the email alerts on.

## 2. Create the VM

Go to **Compute Engine → VM instances → Create instance** (enable the Compute Engine API if asked).

| Setting | Choose | Why |
| --- | --- | --- |
| Name | `letsmeet` | Any name works |
| Region | **`us-central1` (Iowa)**, `us-west1` (Oregon) or `us-east1` (South Carolina) | Only these 3 are free. Other regions, including Singapore, are billed |
| Machine | **E2 → `e2-micro`** | The only free machine type |
| Boot disk → Change | **Debian** (the default version), disk type **Standard persistent disk**, size **10–30 GB** | The default "Balanced" disk is billed. Standard up to 30 GB is free |
| Firewall | Leave HTTP and HTTPS **unticked** | The bot only makes outgoing connections |

Everything else can stay as it is. Keep the default external IP: the VM needs it to reach Telegram.

The page shows a monthly cost estimate of a few dollars. That's normal: the free-tier discount is applied
on the bill, not in the estimate. Your $1 budget alert will tell you if anything is actually charged.

Click **Create**. When the VM is running, click **SSH** next to it. A terminal opens in your browser.
Run all the commands below in that terminal.

## 3. Give the VM read access to the repo

The repo is private, so the VM needs a read-only **deploy key**. (If you make the repo public, skip this
step and clone with `https://github.com/TeyYongZhun/LetsMeet_Hackathon.git` instead.)

```bash
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519
ssh-keyscan github.com >> ~/.ssh/known_hosts
cat ~/.ssh/id_ed25519.pub
```

Copy the line it prints. On GitHub, open the repo → **Settings → Deploy keys → Add deploy key**, paste it,
name it `gcp-vm`, and leave **Allow write access** unticked.

## 4. Clone and set up

```bash
sudo apt-get update && sudo apt-get install -y git
git clone git@github.com:TeyYongZhun/LetsMeet_Hackathon.git ~/letsmeet
bash ~/letsmeet/deploy/gcp-setup.sh
```

The script adds swap memory, installs Node.js 22, runs `npm ci` and creates `.env`. The first run stops
and asks you to fill in your settings:

```bash
nano ~/letsmeet/.env
```

Set at least:

```ini
TELEGRAM_BOT_TOKEN=123456:ABC...     # from @BotFather
GEMINI_API_KEY=...                   # or LLM_PROVIDER=auto to run without AI
DEFAULT_TZ=Asia/Singapore
```

Save with `Ctrl+O`, `Enter`, then exit with `Ctrl+X`. Then run the script again:

```bash
bash ~/letsmeet/deploy/gcp-setup.sh
```

It installs a `letsmeet` service that starts on boot and restarts if the bot crashes. You should see
`active (running)` at the end.

> **Stop any other copy first.** Telegram allows only one running copy per bot token. If the bot is also
> running on a laptop, the two fight (`409 Conflict` in the logs). Stop the laptop copy.

## 5. Check it works

In your Telegram group, tag the bot. To watch it live on the VM:

```bash
journalctl -u letsmeet -f      # Ctrl+C to stop watching
```

## Everyday commands

| Task | Command |
| --- | --- |
| Deploy new code (after `git push`) | `bash ~/letsmeet/deploy/gcp-setup.sh` |
| See status | `sudo systemctl status letsmeet` |
| Restart | `sudo systemctl restart letsmeet` |
| Stop | `sudo systemctl stop letsmeet` |
| Recent logs | `journalctl -u letsmeet -n 100` |
| Back up the database | `sudo systemctl stop letsmeet && cp ~/letsmeet/data/slotbot.db ~/slotbot-$(date +%F).db && sudo systemctl start letsmeet` |

Changing `.env` needs a restart: `sudo systemctl restart letsmeet`.
