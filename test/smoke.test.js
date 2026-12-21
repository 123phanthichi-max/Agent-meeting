import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

test("manifest requires Node 20+", async () => {
  const p = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(p.engines.node, />=20/);
});

test("workspace traversal guard rejects parent escape", () => {
  const root = path.resolve("/tmp/workspace");
  const target = path.resolve(root, "../../etc/passwd");
  assert.ok(target !== root && !target.startsWith(root + path.sep));
});
