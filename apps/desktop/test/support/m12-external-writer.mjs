import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const [official] = process.argv.slice(2);
const startedEpochMs = performance.timeOrigin + performance.now();
// 预期稿只由观察器通过 stdin 交给这个独立写者；盘上不留下恢复进程可读取的夹具副本。
const bytes = fs.readFileSync(0);
const parent = path.dirname(official);
const temp = path.join(parent, `.independent-writer-${process.pid}`);
const fd = fs.openSync(temp, "wx", 0o644);
try {
  fs.writeFileSync(fd, bytes);
  fs.fsyncSync(fd);
} finally {
  fs.closeSync(fd);
}
fs.renameSync(temp, official);
const dirFd = fs.openSync(parent, "r");
try {
  fs.fsyncSync(dirFd);
} finally {
  fs.closeSync(dirFd);
}
console.log(JSON.stringify({
  pid: process.pid, official, startedEpochMs, finishedEpochMs: performance.timeOrigin + performance.now(),
  sha256: createHash("sha256").update(bytes).digest("hex"),
}));
