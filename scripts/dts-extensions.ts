// Add .js to relative imports in the emitted .d.ts files, so TypeScript
// can resolve them under Node's ESM rules ("type": "module").
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = "dist";
for (const file of readdirSync(dir).filter((f) => f.endsWith(".d.ts"))) {
  const path = join(dir, file);
  const text = readFileSync(path, "utf8").replace(
    /(from\s+["'])(\.{1,2}\/[^"']+?)(?<!\.js)(["'])/g,
    "$1$2.js$3",
  );
  writeFileSync(path, text);
}
