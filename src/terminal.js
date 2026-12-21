import { spawn } from "node:child_process";
import path from "node:path";
import { realpath } from "node:fs/promises";

const DEFAULT_ALLOWED = "git,npm,node,python,python3,pytest,ls,pwd,cat,find,grep,sed,head,tail,tar,unzip,zip,cmake,make,gradle,java,godot,blender";
const ALLOWED = new Set((process.env.TERMINAL_ALLOWED_COMMANDS || DEFAULT_ALLOWED).split(",").map(x => x.trim()).filter(Boolean));
const MAX_OUTPUT = 24000;
const MAX_TIMEOUT = 120000;

function parseCommand(input) {
  if (typeof input !== "string" || !input.trim() || input.length > 2000) throw Error("Command must be 1–2000 characters");
  if (/[\r\n\u0000;]/.test(input) || /[|&<>\u0060]/.test(input)) throw Error("Shell operators, redirects, pipes and multiline commands are disabled; run one command at a time");
  const args = [];
  let token = "", quote = "";
  for (const ch of input.trim()) {
    if (quote) {
      if (ch === quote) quote = "";
      else token += ch;
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (/\s/.test(ch)) {
      if (token) { args.push(token); token = ""; }
    } else token += ch;
  }
  if (quote) throw Error("Unclosed quote in command");
  if (token) args.push(token);
  if (!args.length) throw Error("Empty command");
  if (args[0].includes("/") || args[0].includes("\\") || !ALLOWED.has(args[0])) throw Error("Executable is not allowlisted: " + args[0]);
  return args;
}

export async function runTerminalCommand({ root, command, cwd = ".", timeoutMs = 60000 }) {
  const args = parseCommand(command);
  const rootPath = await realpath(root);
  if (typeof cwd !== "string" || path.isAbsolute(cwd)) throw Error("cwd must be a relative workspace path");
  const requested = path.resolve(rootPath, cwd);
  if (requested !== rootPath && !requested.startsWith(rootPath + path.sep)) throw Error("cwd escapes workspace root");
  const actualCwd = await realpath(requested);
  if (actualCwd !== rootPath && !actualCwd.startsWith(rootPath + path.sep)) throw Error("cwd symlink escapes workspace root");
  const timeout = Math.min(MAX_TIMEOUT, Math.max(1000, Number(timeoutMs) || 60000));
  return new Promise((resolve, reject) => {
    const child = spawn(args[0], args.slice(1), {
      cwd: actualCwd,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH || "", HOME: process.env.HOME || "", CI: "1", LANG: process.env.LANG || "C.UTF-8" }
    });
    let output = "", settled = false, timedOut = false;
    const collect = chunk => {
      if (output.length < MAX_OUTPUT) output += chunk.toString("utf8").slice(0, MAX_OUTPUT - output.length);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeout);
    child.on("error", error => finish(reject, error));
    child.on("close", code => finish(resolve, {
      command,
      cwd,
      exitCode: code,
      timedOut,
      output: output.slice(0, MAX_OUTPUT)
    }));
  });
}
