import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, realpathSync } from "node:fs";
import { resolve, join } from "node:path";

const [kind, root, ...extra] = process.argv.slice(2);
const hash = createHash("sha256");
const add = (value) => hash.update(JSON.stringify(value) + "\n");

function visit(path, name, dependencies = false, parents = new Set(), entry) {
  const file = join(root, path);
  const linked = entry?.isSymbolicLink();
  const type = !entry || linked ? statSync(file) : entry;
  add([name, type.isDirectory()]);
  if (type.isDirectory()) {
    const physical = linked ? realpathSync(file) : file;
    if (parents.has(physical)) throw new Error("cyclic build input");
    parents.add(physical);
    const children = readdirSync(file, { withFileTypes: true })
      .filter((child) => kind !== "dist" || child.name !== ".etape-build-key")
      .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const child of children) {
      visit(join(path, child.name), name + "/" + child.name, dependencies, parents, child);
    }
    parents.delete(physical);
  } else if (type.isFile()) {
    if (dependencies) {
      const stats = statSync(file);
      add([stats.size, stats.mtimeMs, stats.ctimeMs, linked ? realpathSync(file) : null]);
    } else {
      add(createHash("sha256").update(readFileSync(file)).digest("hex"));
    }
  } else {
    throw new Error("unsupported build input");
  }
}

try {
  add([kind, resolve(root), process.version, extra]);
  if (kind === "ui") {
    // Include Vite env and TypeScript settings, including user-local inputs.
    add(Object.entries(process.env).filter(([name]) => !/^(ETAPE_(STARTUP_|SPLASH_|NO_OPEN$)|SLOG_LEVEL$)/i.test(name))
      .sort(([a], [b]) => a.localeCompare(b)));
    const ignored = new Set(["dist", "node_modules", "test-results", ".playwright-mcp"]);
    for (const entry of readdirSync(root).sort()) {
      if (!ignored.has(entry) && !entry.endsWith(".tsbuildinfo")) visit(entry, entry);
    }
    visit("node_modules", "node_modules", true);
  } else if (kind === "dist") {
    statSync(join(root, "index.html"));
    visit(".", "dist");
  } else {
    for (const entry of ["assets/etape.ico", "versioninfo.json"]) visit(entry, entry);
  }
  console.log(hash.digest("hex"));
} catch (error) {
  console.error("Could not verify build inputs or outputs:", error.code ?? error.message);
  process.exitCode = 1;
}
