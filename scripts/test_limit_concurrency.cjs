// 노트 여러 개를 요청할 때 동시 요청 수를 지키는지 (web/src/lib/limitConcurrency.ts).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("../web/node_modules/typescript");
const source = fs.readFileSync(require("node:path").join(__dirname, "../web/src/lib/limitConcurrency.ts"), "utf8");
const context = { exports: {} };
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context);
(async () => {
  let running = 0;
  let most = 0;
  const results = await context.exports.settleLimited(Array.from({ length: 50 }, (_, i) => i), 4, async (i) => {
    most = Math.max(most, ++running);
    await new Promise((done) => setTimeout(done, i % 3));
    running -= 1;
    if (i === 7) throw new Error("seven");
    return i * 2;
  });
  assert.equal(most, 4);
  assert.equal(results.length, 50);
  assert.equal(results[7].status, "rejected");
  assert.ok(results.every((result, i) => i === 7 || result.value === i * 2));
  assert.equal((await context.exports.settleLimited([], 4, async () => 1)).length, 0);
  console.log("PASS: request limit, order, failures");
})();
