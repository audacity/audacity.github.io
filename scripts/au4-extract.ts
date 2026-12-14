import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { parseAppMenu } from "./au4-extract/parse-appmenu";
import { parseCommandsRegister } from "./au4-extract/parse-commands";
import {
  collectCommandConstants,
  collectTypedCommands,
  type TypedCommand,
} from "./au4-extract/cpp-utils";
import {
  parseBuiltinEffectSymbols,
  parseBuiltinLoader,
  parseNyquistHeader,
} from "./au4-extract/parse-effects";
import { parsePreferences } from "./au4-extract/parse-preferences";
import { parseShortcuts } from "./au4-extract/parse-shortcuts";
import type { Au4Action, Au4Effect, Au4MenuNode } from "./au4-extract/types";

/**
 * Extracts the user-facing surface of Audacity 4 — shortcuts, actions, the
 * menu tree, effects, preference pages — from its source tree into committed
 * JSON under src/data/au4/.
 *
 * The JSON is the site's build input: builds and CI never need the C++
 * checkout, only regeneration does. Serialization is deterministic, so drift
 * against a newer Audacity checkout is an ordinary `git diff`, and meta.json
 * records which upstream commit the data came from.
 *
 *   bun run extract:au4            regenerate src/data/au4/
 *   bun run extract:au4:check      exit 1 if regeneration would change it
 *
 * The Audacity repo is found via $AU4_REPO, defaulting to ../audacity.
 *
 * This version reads the Audacity 4.1 layout (master from December 2026):
 * commands are `CommandInfo` blocks in each module's `*commandsregister.cpp`,
 * named by `Command` constants in its `*commands.h`, and default shortcuts
 * are shortcuts.json. The 4.0 layout (UiAction files, shortcuts.xml) is read
 * by the extractor on main, which still feeds the live 4.0 manual.
 */

const execFileAsync = promisify(execFile);

const AU4_REPO = resolve(
  import.meta.dir,
  "..",
  process.env.AU4_REPO ?? "../audacity",
);
const OUTPUT_DIR = resolve(import.meta.dir, "../src/data/au4");

const SHORTCUTS_JSON = "src/app/configs/data/shortcuts.json";
const SHORTCUTS_MAC_JSON = "src/app/configs/data/shortcuts_mac.json";
const MUSE_FRAMEWORK = "muse/framework";
const APPMENU_CPP = "src/appshell/qml/Audacity/AppShell/appmenumodel.cpp";
const BUILTIN_DIR = "src/effects/builtin_collection";
const BUILTIN_LOADER = `${BUILTIN_DIR}/internal/builtincollectionloader.cpp`;
const AU3_BASE_EFFECTS_DIR = "au3/libraries/au3-builtin-effects";
const NYQUIST_DIR = "share/nyquist-plug-ins";
const PREFERENCES_CPP =
  "src/preferences/qml/Audacity/Preferences/preferencesmodel.cpp";

async function au4File(relPath: string): Promise<string> {
  const abs = join(AU4_REPO, relPath);
  if (!existsSync(abs)) {
    throw new Error(
      `Expected Audacity source file missing: ${abs}\n` +
        `If the file moved upstream, that is itself drift — update the path ` +
        `in scripts/au4-extract.ts. If the repo is elsewhere, set AU4_REPO.`,
    );
  }
  return readFile(abs, "utf8");
}

async function extract() {
  if (!existsSync(AU4_REPO)) {
    throw new Error(
      `Audacity repo not found at ${AU4_REPO} — set AU4_REPO to its path.`,
    );
  }

  const warnings: string[] = [];
  const counts: Record<string, number> = {};

  // Shortcuts
  const shortcutsResult = parseShortcuts(
    await au4File(SHORTCUTS_JSON),
    existsSync(join(AU4_REPO, SHORTCUTS_MAC_JSON))
      ? await au4File(SHORTCUTS_MAC_JSON)
      : null,
  );
  warnings.push(...shortcutsResult.warnings);
  counts.shortcuts = shortcutsResult.shortcuts.length;

  // Command constants, from every module's *commands.h (and any other
  // header that declares one). The shared MuseScore framework, a git
  // submodule at muse/, defines the commands behind keyboard navigation,
  // the dock layout, updates and diagnostics.
  const listFiles = async (dir: string) =>
    (
      await readdir(join(AU4_REPO, dir), {
        recursive: true,
        withFileTypes: true,
      })
    )
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .sort();
  const srcFiles = await listFiles("src");
  if (!existsSync(join(AU4_REPO, MUSE_FRAMEWORK, "rcommand"))) {
    throw new Error(
      `The muse framework submodule is missing at ${join(AU4_REPO, MUSE_FRAMEWORK)}.\n` +
        `Run \`git submodule update --init --depth 1 muse\` in the Audacity checkout.`,
    );
  }
  const museFiles = await listFiles(MUSE_FRAMEWORK);
  const commandConstants = new Map<string, string>();
  const typedCommands = new Map<string, TypedCommand>();
  for (const abs of [...srcFiles, ...museFiles].filter((f) =>
    f.endsWith(".h"),
  )) {
    const header = await readFile(abs, "utf8");
    for (const [name, uri] of collectCommandConstants(header)) {
      commandConstants.set(name, uri);
    }
    for (const [name, typed] of collectTypedCommands(header)) {
      typedCommands.set(name, typed);
    }
  }
  counts.commandConstants = commandConstants.size;

  // Actions: the CommandInfo blocks in every *commandsregister.cpp. The
  // module is the register's top-level directory under src/.
  const registers = srcFiles.filter((f) => f.endsWith("commandsregister.cpp"));
  if (registers.length === 0) {
    throw new Error(
      `No *commandsregister.cpp under ${join(AU4_REPO, "src")}: is this an ` +
        `Audacity 4.1 checkout? The 4.0 layout is read by the extractor on main.`,
    );
  }
  const actions: Au4Action[] = [];
  for (const abs of registers) {
    const module = abs.slice(join(AU4_REPO, "src").length + 1).split("/")[0];
    const result = parseCommandsRegister(
      await readFile(abs, "utf8"),
      module,
      commandConstants,
      typedCommands,
    );
    warnings.push(...result.warnings);
    actions.push(...result.actions);
  }

  // Menus
  const menusResult = parseAppMenu(
    await au4File(APPMENU_CPP),
    commandConstants,
  );
  warnings.push(...menusResult.warnings);
  counts.menus = menusResult.menus.length;

  // Framework commands join actions.json only when Audacity uses them: in
  // its menu bar or its default shortcuts. The framework also registers
  // commands for MuseScore-only modules (MIDI, MuseSampler, …).
  const used = new Set(shortcutsResult.shortcuts.map((s) => s.action));
  const collectCodes = (nodes: Au4MenuNode[]) => {
    for (const n of nodes) {
      if (n.type === "item") used.add(n.code);
      else if (n.type === "menu") collectCodes(n.children);
    }
  };
  collectCodes(menusResult.menus);
  const known = new Set(actions.map((a) => a.code));
  for (const abs of museFiles.filter((f) =>
    f.endsWith("commandsregister.cpp"),
  )) {
    const result = parseCommandsRegister(
      await readFile(abs, "utf8"),
      "muse",
      commandConstants,
      typedCommands,
    );
    for (const action of result.actions) {
      if (!used.has(action.code) || known.has(action.code)) continue;
      // Framework commands are grouped by their URI's host: "navigation",
      // "dock", "update", …
      action.module = action.code.match(/^command:\/\/([^/]+)/)?.[1] ?? "muse";
      actions.push(action);
      known.add(action.code);
    }
  }
  counts.actions = actions.length;

  // Effects: built-ins (Symbol declarations joined to the loader registry).
  // Some effects declare their Symbol on the au3 base class instead
  // (BassTrebleEffect → BassTrebleBase), so both trees are scanned.
  const symbols: Array<{ className: string; name: string; source: string }> =
    [];
  for (const dir of [BUILTIN_DIR, AU3_BASE_EFFECTS_DIR]) {
    const root = join(AU4_REPO, dir);
    for (const entry of await readdir(root, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile() || !entry.name.endsWith(".cpp")) continue;
      const abs = join(entry.parentPath, entry.name);
      const rel = abs.slice(root.length + 1);
      const result = parseBuiltinEffectSymbols(
        await readFile(abs, "utf8"),
        rel,
      );
      warnings.push(...result.warnings);
      symbols.push(...result.effects);
    }
  }
  const loader = parseBuiltinLoader(await au4File(BUILTIN_LOADER));
  const effects: Au4Effect[] = [];
  for (const className of loader.registered) {
    const baseName = `${className.replace(/(Effect|Generator)$/, "")}Base`;
    const symbol =
      symbols.find((s) => s.className === className) ??
      symbols.find((s) => s.className === baseName);
    if (!symbol) {
      warnings.push(`effects: registered ${className} has no parsed Symbol`);
      continue;
    }
    effects.push({
      name: symbol.name,
      family: "builtin",
      kind: className.includes("Generator") ? "generator" : "effect",
      source: symbol.source,
      hasView: loader.withView.includes(className),
    });
  }
  counts.builtinEffects = effects.length;

  // …and shipped Nyquist plug-ins.
  let nyquistCount = 0;
  for (const name of (await readdir(join(AU4_REPO, NYQUIST_DIR))).sort()) {
    if (!name.endsWith(".ny")) continue;
    const { effect, warning } = parseNyquistHeader(
      await readFile(join(AU4_REPO, NYQUIST_DIR, name), "utf8"),
      name,
    );
    if (warning) warnings.push(warning);
    if (effect) {
      effects.push(effect);
      nyquistCount++;
    }
  }
  counts.nyquistEffects = nyquistCount;

  // Preferences
  const prefsResult = parsePreferences(await au4File(PREFERENCES_CPP));
  warnings.push(...prefsResult.warnings);
  counts.preferencePages = prefsResult.pages.length;

  const au4Commit = (
    await execFileAsync("git", ["-C", AU4_REPO, "rev-parse", "HEAD"])
  ).stdout.trim();

  const sortedEffects = [...effects].sort(
    (a, b) => a.family.localeCompare(b.family) || a.name.localeCompare(b.name),
  );
  const sortedActions = [...actions].sort(
    (a, b) => a.module.localeCompare(b.module) || a.code.localeCompare(b.code),
  );
  const sortedShortcuts = [...shortcutsResult.shortcuts].sort((a, b) =>
    a.action.localeCompare(b.action),
  );

  return {
    files: {
      "shortcuts.json": sortedShortcuts,
      "actions.json": sortedActions,
      // Menu order is the menu bar's own order — not sorted.
      "menus.json": menusResult.menus,
      "effects.json": sortedEffects,
      "preferences.json": prefsResult.pages,
      "meta.json": {
        au4Commit,
        // Extraction date deliberately omitted from the data: it would make
        // every re-run a diff even when nothing changed upstream.
        counts,
        warnings: warnings.sort(),
      },
    } as Record<string, unknown>,
    warnings,
  };
}

function serialize(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

async function main() {
  const check = process.argv.includes("--check");
  const { files, warnings } = await extract();

  if (warnings.length > 0) {
    console.warn(`⚠ ${warnings.length} extraction warning(s):`);
    for (const w of warnings) console.warn(`  - ${w}`);
  }

  if (check) {
    const stale: string[] = [];
    for (const [name, value] of Object.entries(files)) {
      const target = join(OUTPUT_DIR, name);
      const current = existsSync(target)
        ? await readFile(target, "utf8")
        : null;
      if (current !== serialize(value)) stale.push(name);
    }
    if (stale.length > 0) {
      console.error(
        `Drift against ${AU4_REPO}: ${stale.join(", ")} would change. ` +
          `Run \`bun run extract:au4\` and review the diff.`,
      );
      process.exit(1);
    }
    console.log("src/data/au4 is up to date with the Audacity checkout.");
    return;
  }

  await mkdir(OUTPUT_DIR, { recursive: true });
  for (const [name, value] of Object.entries(files)) {
    await writeFile(join(OUTPUT_DIR, name), serialize(value));
  }
  const summary = Object.entries(
    (files["meta.json"] as { counts: Record<string, number> }).counts,
  )
    .map(([k, v]) => `${k} ${v}`)
    .join(", ");
  console.log(`Wrote src/data/au4/ (${summary}).`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
