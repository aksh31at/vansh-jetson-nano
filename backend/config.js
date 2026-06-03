/**
 * config.js — All configurable connection strings and settings.
 *
 * Priority: process.env (from .env file) > defaults below.
 * Edit .env — do NOT hardcode secrets or IPs in this file.
 */

require('dotenv').config();

module.exports = {

  // ─── Server ───────────────────────────────────────────────────────────────
  PORT:  parseInt(process.env.PORT)  || 3000,
  HOST:  process.env.HOST            || '0.0.0.0',

  // ─── Camera ───────────────────────────────────────────────────────────────
  // URL of the MJPEG stream from mjpg-streamer, OpenCV, or IP camera
  // e.g.  http://localhost:8080/?action=stream
  CAMERA_STREAM_URL: process.env.CAMERA_STREAM_URL || '',

  // ─── libgpiod chip ────────────────────────────────────────────────────────
  // Run `gpiodetect` on your Jetson to find the correct chip name.
  // For most Jetson Nano boards this is gpiochip0 (auto-detected if blank).
  GPIOD_CHIP: process.env.GPIOD_CHIP || '',

  // ─── Motor GPIO Pins (BCM / libgpiod line numbers) ────────────────────────
  // Connect to motor driver IN1/IN2/IN3/IN4/ENA/ENB
  // Run `gpioinfo` to list all available lines on your board
  MOTOR_LEFT_FORWARD:   parseInt(process.env.MOTOR_LEFT_FORWARD)   || 17,
  MOTOR_LEFT_BACKWARD:  parseInt(process.env.MOTOR_LEFT_BACKWARD)  || 27,
  MOTOR_RIGHT_FORWARD:  parseInt(process.env.MOTOR_RIGHT_FORWARD)  || 22,
  MOTOR_RIGHT_BACKWARD: parseInt(process.env.MOTOR_RIGHT_BACKWARD) || 23,
  MOTOR_ENABLE_LEFT:    parseInt(process.env.MOTOR_ENABLE_LEFT)    || 24,
  MOTOR_ENABLE_RIGHT:   parseInt(process.env.MOTOR_ENABLE_RIGHT)   || 25,

  // ─── GPIO Panel Pins ──────────────────────────────────────────────────────
  // Comma-separated GPIO line numbers to expose in the UI pin panel
  GPIO_PINS: process.env.GPIO_PINS
    ? process.env.GPIO_PINS.split(',').map(s => parseInt(s.trim(), 10))
    : [11, 12, 13, 15, 16, 18, 19, 21],

  // ─── Robot Services (systemd) ─────────────────────────────────────────────
  // Comma-separated systemd service names controllable from the UI
  ROBOT_SERVICES: process.env.ROBOT_SERVICES
    ? process.env.ROBOT_SERVICES.split(',').map(s => s.trim())
    : ['robot-main', 'roscore', 'camera-server', 'lidar-driver'],

  // ─── Shell ────────────────────────────────────────────────────────────────
  SHELL_CWD:         process.env.SHELL_CWD         || require('os').homedir(),
  SHELL_TIMEOUT_MS:  parseInt(process.env.SHELL_TIMEOUT_MS) || 30000,
};
