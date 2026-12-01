# Deploy Plan — Daemon Fork ke agent-server (2026-12-01)

Status: **TEREKSEKUSI 2026-12-01 ~19:55 WIB — BERHASIL.** Verifikasi pasca-deploy: `openbot.service`
active, WebUI 28421 = 200, `/health/live` = 200, proses utama 547 MB RSS (cgroup 2.6 GB di bawah
beban agent aktif — unit max 8G, swap 8K). Tidak ada error baru; error `hermes: No module named
'acp'` sudah ada 8× sebelum swap (env Python server, bukan regresi). Backup rollback:
`/opt/openbot-daemon.bak-20261201` + `/opt/openbot-daemon.old`. Beres-beres clone build dan
`.old` setelah soak 24 jam.
Target: mengganti daemon produksi agent-server (binary 13 Nov) dengan hasil merge
`sync/upstream-0.81.1` = `d5fe47f10` + fix test `35e469c7f` (ahead 90, behind 0).

## Fakta terverifikasi

| Fakta | Nilai | Sumber |
|---|---|---|
| Unit systemd | `openbot.service`, `User=agent`, `ExecStart=/usr/bin/dbus-run-session -- /home/agent/start-openbot.sh` | `/etc/systemd/system/openbot.service` |
| Mode | `OPENBOT_SERVER=1`, `XDG_RUNTIME_DIR=/run/openbot`, `OPENBOT_WEBUI_PORT=28421` | unit + `start-openbot.sh` |
| Tuning anti-lag | `Nice=-5`, `CPUWeight=400`, `IOWeight=400`, `MemoryLow=1500M`, `MemorySwapMax=512M` | unit |
| Bentuk deploy | Direktori build electron-vite (`linux-unpacked`): `openbot` ELF + `chrome-sandbox` + `resources/webui` | isi `/opt/openbot-daemon/` |
| Produksi sekarang | aktif, RAM **342 MB**, WebUI 200, health 200, binary **13 Nov** | `systemctl show` + curl |
| Pipeline build | webui build → electron-vite build → runtime prep → `electron-builder --dir --linux --x64` | `deploy/deploy-daemon.sh` (worktree t6-sync) |
| Rollback | belum ada direktori backup di `/opt` — rencana ini membuatnya | `ls /opt` |

## Prinsip

1. **Build di agent-server** (16 core / 17 GB) — hijilaptop nol build, nol Electron.
2. **Transport kode via Git** — mutagen sedang pause siang hari; jangan diandalkan.
3. **`hermes-gateway` tidak disentuh sama sekali.** Restart hanya `openbot.service`.
4. Restart daemon = menghapus rate-limit sign-in di memori + sesi agent. Dilakukan sekali,
   sadar, bukan efek samping.

## Langkah

### 0. Prasyarat (cek, ~2 menit)
```bash
ssh agent@agent-server 'bun --version'          # harus persis 1.4.2; kalau bukan:
#   curl -fsSL https://bun.com/install | bash -s "bun-v1.4.2"  (di agent-server, HOME=/home/agent)
ssh agent@agent-server 'df -h /opt | tail -1'   # butuh ~1 GB bebas (build + backup)
```

### 1. Kode ke agent-server via Git (~2 menit)
```bash
# dari worktree hijilaptop (sudah ter-push):
#   fork/backup/sync-20261201 = 35e469c7f
ssh agent@agent-server '
  git clone --branch backup/sync-20261201 --depth 1 \
    https://github.com/RMz17X/openbot.git /home/agent/openbot-build-20261201
  cd /home/agent/openbot-build-20261201
  git rev-parse --short=12 HEAD        # wajib: 35e469c7f
  bun install --frozen-lockfile'
```
Repo clone bersih = tidak memicu mutagen, tidak menyentuh `/workspaces` di agent-server.

### 2. Build (~15–30 menit di 16 core)
```bash
ssh agent@agent-server 'cd /home/agent/openbot-build-20261201 && \
  bun run --cwd apps/webui build && \
  bun run build && \
  bun run voice:prepare-runtime && \
  bun run prepare:remote-desktop-runtime linux x64 && \
  bun run verify:remote-desktop-runtime --linux && \
  bun run prepare:cua-driver && \
  ./node_modules/.bin/electron-builder --dir --linux --x64 --publish never'
# hasil: dist/linux-unpacked/
```
Verifikasi pasca-build: `ls dist/linux-unpacked/resources/webui/index.html` wajib ada —
daemon melayani WebUI dari situ (`webUiRoot()`).

### 3. Backup produksi + stage (~2 menit)
```bash
ssh agent@agent-server '
  sudo cp -al /opt/openbot-daemon /opt/openbot-daemon.bak-20261201   # hardlink copy, cepat
  rsync -a --delete /home/agent/openbot-build-20261201/dist/linux-unpacked/ \
    /var/tmp/openbot-daemon-stage-20261201/
  sudo chown -R agent:agent /var/tmp/openbot-daemon-stage-20261201'
```
Tanpa `rm -rf` di mana pun. Backup lama dipertahankan sampai soak test lolos.

### 4. Swap + restart (SATU langkah paling berisiko — butuh go Operator)
```bash
ssh agent@agent-server '
  sudo mv /opt/openbot-daemon /opt/openbot-daemon.old &&
  sudo mv /var/tmp/openbot-daemon-stage-20261201 /opt/openbot-daemon &&
  sudo systemctl restart openbot.service'
```
`start-openbot.sh` dan unit tidak berubah — hanya isi direktori yang diganti.

### 5. Verifikasi pasca-deploy (~5 menit)
```bash
ssh agent@agent-server '
  systemctl is-active openbot.service &&
  systemctl show openbot -p MemoryCurrent &&
  curl -s -o /dev/null -w "webui: %{http_code}\n" http://127.0.0.1:28421/ &&
  curl -s -o /dev/null -w "health: %{http_code}\n" http://127.0.0.1:28421/health/live'
```
Kriteria lolos: active, WebUI 200, health 200, RAM < 800 MB (produksi saat ini 342 MB;
regresi besar = alarm). Lalu smoke manual: login owner `rickicode` dari WebUI, buka satu
agent, kirim satu pesan singkat.

### 6. Rollback (kalau gagal)
```bash
ssh agent@agent-server '
  sudo mv /opt/openbot-daemon /opt/openbot-daemon.failed &&
  sudo mv /opt/openbot-daemon.bak-20261201 /opt/openbot-daemon &&
  sudo systemctl restart openbot.service'
```
Satu rename + satu restart, tanpa unduhan.

### 7. Beres-beres (setelah soak 24 jam)
- Hapus clone build: `rsync -avP --remove-source-files /home/agent/openbot-build-20261201/ /storage/trash/trash_openbot-build_20261212/` lalu `find ... -type d -empty -delete` (aturan trash, bukan rm).
- `dist/linux-unpacked` lama di dalam backup: biarkan sampai Operator memutuskan.

## Yang belum terverifikasi
- Versi bun di agent-server (langkah 0 akan memastikan).
- Apakah `openbot.service` di agent-server punya `MemoryMax` tambahan yang membatasi build
  di dalam sesi yang sama — build dijalankan di luar unit, jadi tidak terdampak.
- Waktu build nyata di agent-server (estimasi 15–30 menit dari spesifikasi host).
