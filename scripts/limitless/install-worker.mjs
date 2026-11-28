#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { configuration } from "./runtime.mjs";

if (process.platform !== "darwin") throw new Error("Use the deployment's process supervisor on this platform");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
if (process.cwd() !== root) throw new Error("Run from the application checkout");
const env = configuration();
for (const key of ["SUPABASE_URL", "SUPABASE_SECRET_KEY", "SUPABASE_STORAGE_BUCKET", "APP_OWNER_ID", "OPENAI_API_KEY"]) {
  if (!env[key]) throw new Error("Collection runtime settings are incomplete");
}
const codec = spawnSync(env.FFMPEG_BIN || "ffmpeg", ["-version"], { stdio: "ignore" });
if (codec.status !== 0) throw new Error("FFmpeg is required on the transcription worker");
const label = "app.deeplog.pendant-transcription";
const service = "gui/" + process.getuid() + "/" + label;
const agents = path.join(os.homedir(), "Library/LaunchAgents");
const state = path.join(root, ".limitless-db-check");
const destination = path.join(agents, label + ".plist");
fs.mkdirSync(agents, { recursive: true });
fs.mkdirSync(state, { recursive: true, mode: 0o700 });
const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const command = [process.execPath, path.join(root, "scripts/limitless/transcribe.mjs")];
const content = '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
  '<plist version="1.0"><dict>' +
  '<key>Label</key><string>' + label + '</string>' +
  '<key>ProgramArguments</key><array>' + command.map(x => '<string>' + escape(x) + '</string>').join("") + '</array>' +
  '<key>WorkingDirectory</key><string>' + escape(root) + '</string>' +
  '<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>30</integer>' +
  '<key>StandardOutPath</key><string>' + escape(path.join(state, "transcription-worker.log")) + '</string>' +
  '<key>StandardErrorPath</key><string>' + escape(path.join(state, "transcription-worker.log")) + '</string>' +
  '</dict></plist>\n';
const existing = spawnSync("launchctl", ["print", service], { encoding: "utf8" });
if (existing.status === 0) {
  if (!fs.existsSync(destination) || fs.readFileSync(destination, "utf8") !== content) {
    throw new Error("A worker is already supervised with different settings; inspect it before changing ownership");
  }
  console.log("Existing transcription supervisor retained");
} else {
  if (fs.existsSync(destination) && fs.readFileSync(destination, "utf8") !== content) {
    throw new Error("Existing supervisor configuration differs; it was preserved");
  }
  fs.writeFileSync(destination + ".tmp", content, { mode: 0o600 });
  fs.renameSync(destination + ".tmp", destination);
  const result = spawnSync("launchctl", ["bootstrap", "gui/" + process.getuid(), destination], { encoding: "utf8" });
  if (result.status !== 0) throw new Error("Could not start the transcription supervisor");
  console.log("Transcription supervisor installed; verify the live Processes report");
}
