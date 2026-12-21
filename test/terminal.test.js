import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { runTerminalCommand } from "../src/terminal.js";

test("terminal runs allowlisted commands inside the workspace without a shell", async () => {
 const root=await mkdtemp(path.join(os.tmpdir(),"agenthub-terminal-"));
 try {
  const result=await runTerminalCommand({root,command:"node --version"});
  assert.equal(result.exitCode,0);
  assert.match(result.output,/v\d+/);
 } finally { await rm(root,{recursive:true,force:true}); }
});

test("terminal rejects shell chaining and redirection", async () => {
 const root=await mkdtemp(path.join(os.tmpdir(),"agenthub-terminal-"));
 try {
  await assert.rejects(runTerminalCommand({root,command:"node --version; pwd"}),/Shell operators/);
  await assert.rejects(runTerminalCommand({root,command:"node --version > out.txt"}),/Shell operators/);
 } finally { await rm(root,{recursive:true,force:true}); }
});

test("terminal rejects commands outside the allowlist and workspace traversal", async () => {
 const root=await mkdtemp(path.join(os.tmpdir(),"agenthub-terminal-"));
 try {
  await assert.rejects(runTerminalCommand({root,command:"sh -c echo"}),/not allowlisted/);
  await assert.rejects(runTerminalCommand({root,command:"pwd",cwd:"../"}),/escapes workspace/);
 } finally { await rm(root,{recursive:true,force:true}); }
});
