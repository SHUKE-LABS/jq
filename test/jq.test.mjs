import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const bin = fileURLToPath(new URL("../bin/jq.mjs", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "shukelabs-jq-"));
const file = (name, text) => {
  const p = join(dir, name);
  writeFileSync(p, text);
  return p;
};
const obj = file("obj.json", '{"z":1,"a":"中文","p":"X:\\\\other"}\n');
const stream = file("stream.json", '{"a":1}\n{"a":2}\n');
const prog = file("prog.jq", ".a\n");
const text = file("text.txt", "line1\nline2\n");
const a = file("a.txt", "a\n"), b = file("b.txt", "b\n");
const x = file("x.txt", "x"), y = file("y.txt", "y\n");
const one = file("one.json", "1 2\n");
const missing = join(dir, "nope.json");

const jq = (args, stdin = "") => {
  const r = spawnSync(process.execPath, [bin, ...args], { input: stdin, encoding: "utf8", timeout: 20000 });
  return { out: r.stdout, err: r.stderr, code: r.status };
};

// [name, args, stdin, expected stdout, expected exit code]
const cases = [
  ["identity pretty-prints", ["."], '{"a":[1,2]}', '{\n  "a": [\n    1,\n    2\n  ]\n}\n', 0],
  ["key order is kept", ["-c", "."], '{"b":1,"a":2}', '{"b":1,"a":2}\n', 0],
  ["raw output", ["-r", ".[]"], '["a","b"]', "a\nb\n", 0],
  ["leading and trailing whitespace survives", ["-r", "."], '"  x  \\n\\n"', "  x  \n\n\n", 0],
  ["join output has no newline", ["-j", ".[]"], '["a","b"]', "ab", 0],
  ["--arg", ["-r", "--arg", "n", "x", "$n"], "null", "x\n", 0],
  ["--argjson", ["-c", "--argjson", "v", '{"k":1}', "$v"], "null", '{"k":1}\n', 0],
  ["bundled short options", ["-nc", "{a:1}"], "", '{"a":1}\n', 0],
  ["-n does not need stdin", ["-n", "1+1"], "", "2\n", 0],
  ["-n with input reads stdin", ["-n", "[inputs]", "-c"], "1 2", "[1,2]\n", 0],
  ["slurp", ["-c", "-s", "."], "1 2", "[1,2]\n", 0],
  ["-e true exits 0", ["-e", ".a"], '{"a":1}', "1\n", 0],
  ["-e false exits 1", ["-e", ".a"], '{"a":false}', "false\n", 1],
  ["-e null exits 1", ["-e", ".a"], "{}", "null\n", 1],
  ["@sh", ["-r", "@sh"], '["a b","c"]', "'a b' 'c'\n", 0],
  ["file input keeps backslash and unicode", ["-c", ".", obj], "", '{"z":1,"a":"中文","p":"X:\\\\other"}\n', 0],
  ["multiple files", ["-c", ".a", stream, stream], "", "1\n2\n1\n2\n", 0],
  ["--slurpfile", ["-nc", "--slurpfile", "s", stream, "$s"], "", '[{"a":1},{"a":2}]\n', 0],
  ["--rawfile", ["-n", "--rawfile", "t", text, "$t"], "", '"line1\\nline2\\n"\n', 0],
  ["-f reads the filter from a file", ["-f", prog, stream], "", "1\n2\n", 0],
  ["-- ends options", ["-n", "--", "-1"], "", "-1\n", 0],
  ["-f inside a bundle", ["-nrf", prog], "", "null\n", 0],
  ["no filter defaults to .", [], '{"a":1}', '{\n  "a": 1\n}\n', 0],
  ["files are one continuous stream (-R)", ["-R", ".", a, b], "", '"a"\n"b"\n', 0],
  ["files are one continuous stream (-Rs)", ["-Rs", ".", a, b], "", '"a\\nb\\n"\n', 0],
  ["a file without a final newline runs into the next", ["-R", ".", x, y], "", '"xy"\n', 0],
  ["-n does not open input files", ["-n", "1", missing], "", "1\n", 0],
  ["-n with inputs reads the files", ["-nc", "[inputs]", one], "", "[1,2]\n", 0],
  ["an option value that looks like a flag", ["--arg", "x", "-n", "$x"], "{}", '"-n"\n', 0],
  ["named args keep their order", ["-nc", "--slurpfile", "a", stream, "--arg", "b", "x", "$ARGS.named|keys_unsorted"], "", '["a","b"]\n', 0],
  ["the first of two same-named args wins", ["-nc", "--slurpfile", "x", stream, "--arg", "x", "y", "$x"], "", '[{"a":1},{"a":2}]\n', 0],
  ["-S", ["-S", "-c", "."], '{"b":1,"a":2}', '{"a":2,"b":1}\n', 0],
  ["--tab", ["--tab", "."], '{"a":1}', '{\n\t"a": 1\n}\n', 0],
  ["--indent", ["--indent", "1", "."], '{"a":1}', '{\n "a": 1\n}\n', 0],
  ["-e with no output exits 4", ["-e", "empty"], "{}", "", 4],
  ["options after the filter and files", [".a", stream, "-c"], "", "1\n2\n", 0],
  ["--version", ["--version"], "", "jq-1.8.2\n", 0],
];

for (const [name, args, stdin, out, code] of cases) {
  test(name, () => {
    const r = jq(args, stdin);
    assert.equal(r.out, out, r.err);
    assert.equal(r.code, code, r.err);
  });
}

test("compile error exits 3 with jq's message", () => {
  const r = jq([".["], "{}");
  assert.equal(r.code, 3);
  assert.match(r.err, /jq: 1 compile error/);
});

test("invalid JSON input exits 5 with a parse error", () => {
  const r = jq(["."], "{");
  assert.equal(r.code, 5);
  assert.match(r.err, /jq: parse error/);
});

test("missing file exits 2", () => {
  const r = jq([".", missing]);
  assert.equal(r.code, 2);
  assert.match(r.err, /Could not open/);
});

for (const opt of ["--args", "--jsonargs", "-L", "-cL"]) {
  test(`${opt} is rejected, not silently wrong`, () => {
    const r = jq(["-n", opt, "."]);
    assert.equal(r.code, 2);
    assert.match(r.err, /not supported/);
  });
}

for (const filter of ["{input:1}", ".input", "$__loc__ | {a:1}"]) {
  test(`-n ${filter} does not wait on an open stdin`, async () => {
    const child = spawn(process.execPath, [bin, "-nc", filter], { stdio: ["pipe", "pipe", "pipe"] });
    const code = await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill(); resolve("hung"); }, 10000);
      child.on("exit", (c) => { clearTimeout(timer); resolve(c); });
    });
    child.stdin.destroy();
    assert.equal(code, 0);
  });
}

// Against a native jq, when one is on PATH: same stdout and exit code.
const native = spawnSync("jq", ["--version"], { encoding: "utf8" });
// CI sets REQUIRE_NATIVE_JQ so a runner without jq fails instead of skipping.
const skip = native.status !== 0 && !process.env.REQUIRE_NATIVE_JQ && "no native jq on PATH";
test("matches native jq", { skip }, () => {
  assert.equal(native.status, 0, "native jq not found on PATH");
  for (const [name, args, stdin] of cases) {
    if (args.includes("--version")) continue;
    const want = spawnSync("jq", args, { input: stdin, encoding: "utf8" });
    const got = jq(args, stdin);
    // Native jq on Windows writes CRLF.
    assert.equal(got.out, want.stdout.replace(/\r\n/g, "\n"), `${name} (native ${native.stdout.trim()})`);
    assert.equal(got.code, want.status, name);
  }
});
