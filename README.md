# 🤖 Jetson Robot Control v2.0

A full-stack web app to control a Jetson Nano-powered robot from any browser on the same network.
No cloud, no external services — everything runs locally on the Jetson.

## Features

| Module | What it does |
|---|---|
| Terminal | Run any shell command on the Jetson — output streams live. Destructive commands are blocked. |
| Movement | WASD keyboard or on-screen buttons → GPIO motor driver (L298N / TB6612) |
| Camera | Live MJPEG stream via backend proxy. Auto-reconnects on stall. |
| GPIO | Toggle/read individual GPIO pins from a visual panel |
| Services | Start / Stop / Restart systemd robot services |
| System | Live hostname, CPU load, memory, uptime |

---

## Setup

### Step 1 — Install Node.js 16 on the Jetson

> Jetson Nano runs Ubuntu 18.04 (JetPack 4). Node.js 18+ requires a newer glibc.
> Use NodeSource to install Node 16:

```bash
curl -fsSL https://deb.nodesource.com/setup_16.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v   # should print v16.x.x
```

### Step 2 — Install libgpiod

```bash
sudo apt install -y gpiod
gpiodetect          # lists GPIO chips — note your chip name (usually gpiochip0)
gpioinfo gpiochip0  # lists all lines — use these numbers for motor pins in .env
```

### Step 3 — Clone and configure

```bash
git clone https://github.com/YOUR_USERNAME/jetson-robot-app.git
cd jetson-robot-app/backend
cp ../.env.example .env
nano .env           # fill in your values (see comments)
```

**Minimum values to set in `.env`:**
```env
CAMERA_STREAM_URL=http://localhost:8080/?action=stream
GPIOD_CHIP=gpiochip0
MOTOR_LEFT_FORWARD=17
MOTOR_LEFT_BACKWARD=27
MOTOR_RIGHT_FORWARD=22
MOTOR_RIGHT_BACKWARD=23
MOTOR_ENABLE_LEFT=24
MOTOR_ENABLE_RIGHT=25
ROBOT_SERVICES=robot-main,roscore
```

### Step 4 — Install and run

```bash
npm install
node server.js
```

You'll see the server address in the terminal. Open it in any browser on the same network.

---

## Open in browser

```
http://YOUR_JETSON_IP:3000
```

Enter the Jetson's IP + port in the config bar, click **CONNECT**.

---

## Run permanently (survives reboots)

```bash
sudo nano /etc/systemd/system/robot-control.service
```

```ini
[Unit]
Description=Jetson Robot Control Server
After=network.target

[Service]
Type=simple
User=jetson
WorkingDirectory=/home/jetson/jetson-robot-app/backend
ExecStart=/usr/bin/node server.js
Restart=on-failure
RestartSec=5
EnvironmentFile=/home/jetson/jetson-robot-app/backend/.env

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable robot-control
sudo systemctl start robot-control
sudo systemctl status robot-control
```

---

## Service control (sudo without password)

The app uses `sudo systemctl` to start/stop services. Add a NOPASSWD rule:

```bash
sudo visudo
```

Add at bottom (replace `jetson` with your username and list your services):
```
jetson ALL=(ALL) NOPASSWD: /bin/systemctl start robot-main, /bin/systemctl stop robot-main, /bin/systemctl restart robot-main, /bin/systemctl is-active robot-main
```

---

## Camera setup (mjpg-streamer)

```bash
sudo apt install mjpg-streamer mjpg-streamer-input-uvc mjpg-streamer-output-http

# Run (replace /dev/video0 with your device)
mjpg_streamer \
  -i "input_uvc.so -d /dev/video0 -r 640x480 -f 30" \
  -o "output_http.so -p 8080 -w /usr/share/mjpg-streamer/www"

# Then in .env:
# CAMERA_STREAM_URL=http://localhost:8080/?action=stream
```

---

## Motor driver wiring (L298N example)

| L298N | Jetson GPIO (line #) | .env key |
|---|---|---|
| IN1 | 17 | MOTOR_LEFT_FORWARD |
| IN2 | 27 | MOTOR_LEFT_BACKWARD |
| IN3 | 22 | MOTOR_RIGHT_FORWARD |
| IN4 | 23 | MOTOR_RIGHT_BACKWARD |
| ENA | 24 | MOTOR_ENABLE_LEFT |
| ENB | 25 | MOTOR_ENABLE_RIGHT |

> Run `gpioinfo gpiochip0` to confirm line numbers for your specific carrier board.
> Jetson Nano GPIO numbering can differ from Raspberry Pi BCM numbering.

---

## Terminal safety

The terminal module blocks destructive patterns:
- `rm -rf`, `dd of=/dev/...`, `mkfs`, `shred`, `wipefs`
- Fork bombs, `curl | bash` pipes, `chmod 777 /`
- Commands over 2000 characters

Motors are **automatically stopped** when the browser disconnects.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| "Could not connect" | Check Jetson IP, ensure `node server.js` is running |
| GPIO errors | Run `sudo apt install gpiod`, then `gpiodetect` to verify chip |
| Motors don't move | Check wiring, verify pin numbers with `gpioinfo gpiochip0` |
| Camera offline | Check `CAMERA_STREAM_URL` in `.env`, ensure mjpg-streamer is running |
| Service control fails | Add NOPASSWD sudoers rule (see above) |
| Node.js install fails | Use NodeSource setup_16.x (see Step 1) |
| Port in use | Change `PORT` in `.env` |

---

## Security

This app has no authentication — designed for **private lab networks only**.
Do not expose port 3000 to the public internet.
