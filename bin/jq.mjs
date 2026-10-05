#!/usr/bin/env node
// jq command line over jq-wasm: the official jq compiled to WebAssembly.
// jq runs in a sandbox that cannot see host files, so this wrapper reads
// every file the command line names and hands jq the contents instead.
import { readFileSync } from "node:fs";
import { loadJq } from "jq-wasm";

const jq = await loadJq();

// jq-wasm trims leading and trailing whitespace from jq's output. The real
// jq CLI never does, and `-r`/`-j` output can legitimately start or end with
// spaces or blank lines, so neutralise the trim for the duration of the call.
function run(input, query, opts) {
  const trim = String.prototype.trim;
  String.prototype.trim = function () { return String(this); };
  try {
    return jq.raw(input, query, opts);
  } finally {
    String.prototype.trim = trim;
  }
}

function usage(msg) {
  process.stderr.write(`jq: error: ${msg}\nUse jq --help for help with command-line options.\n`);
  process.exit(2);
}

function read(file) {
  try {
    return readFileSync(file === "-" ? 0 : file, "utf8");
  } catch (e) {
    process.stderr.write(`jq: error: Could not open ${file}: ${e.code === "ENOENT" ? "No such file or directory" : e.message}\n`);
    process.exit(2);
  }
}

// Options that take values, by how many. Every other option is a switch.
const VALUES = { "--arg": 2, "--argjson": 2, "--slurpfile": 2, "--rawfile": 2, "--indent": 1 };
const UNSUPPORTED = new Set(["--args", "--jsonargs", "-L", "--library-path"]);
const NO_INPUT = new Set(["--version", "-V", "-h", "--help", "--build-configuration"]);

const argv = process.argv.slice(2);
const opts = [], positionals = [], switches = new Set();
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--") { positionals.push(...argv.slice(i + 1)); break; }
  if (a === "-" || !a.startsWith("-")) { positionals.push(a); continue; }
  // A bundle (-nrf) is its short options, in order.
  const names = /^-[a-zA-Z]{2,}$/.test(a) ? [...a.slice(1)].map((c) => "-" + c) : [a];
  for (const name of names) {
    if (UNSUPPORTED.has(name) || name.startsWith("--library-path=")) usage(`${name} is not supported by @shukelabs/jq`);
    const n = VALUES[name] ?? 0;
    if (i + n >= argv.length) usage(`${name} takes ${n} parameter${n > 1 ? "s" : ""}`);
    const v = argv.slice(i + 1, i + 1 + n);
    i += n;
    if (name === "-f" || name === "--from-file") switches.add("-f");
    else if (name === "--rawfile") opts.push("--argjson", v[0], JSON.stringify(read(v[1])));
    else if (name === "--slurpfile") {
      const r = run(read(v[1]), ".", ["-c", "-s"]);
      if (r.exitCode !== 0) { process.stderr.write(r.stderr); process.exit(2); }
      opts.push("--argjson", v[0], r.stdout);
    } else {
      opts.push(name, ...v);
      if (n === 0) switches.add(name);
    }
  }
}

// The first positional is the filter, or with -f the file holding it.
let filter = positionals.shift();
if (switches.has("-f") && filter !== undefined) filter = read(filter);
const files = positionals;
const noInput = [...NO_INPUT].some((s) => switches.has(s));
if (filter === undefined && !noInput) {
  // Like jq: default to "." unless both ends are a terminal.
  if (process.stdin.isTTY && process.stdout.isTTY) usage("no filter given");
  filter = ".";
}

// Under -n jq reads input only when the filter calls input/inputs. Skipping
// the read otherwise matters: jq never opens the files then, and reading an
// open-but-idle stdin would hang.
const nullInput = switches.has("-n") || switches.has("--null-input");
const wantsInput = !noInput && (!nullInput || /(?<![.$\w])inputs?\b(?!\s*:)/.test(filter ?? ""));
// jq reads its input files as one continuous stream, so join them as-is.
const input = !wantsInput ? "" : files.length ? files.map(read).join("") : read("-");
const r = run(input, filter ?? ".", opts);
process.stdout.write(r.stdout);
process.stderr.write(r.stderr);
process.exitCode = r.exitCode;
