import type { Au4Shortcut } from "./types";

type ShortcutFile = Array<{
  scope: string;
  shortcuts: Array<{ command: string; sequences?: string[] }>;
}>;

/**
 * Parses Audacity 4.1's default shortcuts: src/app/configs/data/shortcuts.json,
 * plus the macOS overrides in shortcuts_mac.json.
 *
 * The file is a list of scopes ("APP", "PROJECT_PAGE", …), each with
 * `{ command, sequences }` entries. A mac entry replaces the default for the
 * same command on macOS. It becomes `macSequences` rather than a second row,
 * so the data keeps one entry per command.
 */
export function parseShortcuts(
  json: string,
  macJson: string | null = null,
): { shortcuts: Au4Shortcut[]; warnings: string[] } {
  const warnings: string[] = [];
  const shortcuts: Au4Shortcut[] = [];
  const byCommand = new Map<string, Au4Shortcut>();

  const read = (text: string, file: string): ShortcutFile => {
    try {
      const data = JSON.parse(text) as ShortcutFile;
      if (!Array.isArray(data)) throw new Error("not a list of scopes");
      return data;
    } catch (error) {
      warnings.push(`${file}: ${(error as Error).message}`);
      return [];
    }
  };

  for (const group of read(json, "shortcuts.json")) {
    for (const entry of group.shortcuts ?? []) {
      if (!entry.command) {
        warnings.push(
          `shortcuts.json: entry without command in ${group.scope}`,
        );
        continue;
      }
      const existing = byCommand.get(entry.command);
      if (existing) {
        warnings.push(
          `shortcuts.json: ${entry.command} appears in both ${existing.sourceGroup} and ${group.scope}`,
        );
        continue;
      }
      const shortcut: Au4Shortcut = {
        action: entry.command,
        sequences: entry.sequences ?? [],
        sourceGroup: group.scope,
      };
      byCommand.set(entry.command, shortcut);
      shortcuts.push(shortcut);
    }
  }

  if (macJson !== null) {
    for (const group of read(macJson, "shortcuts_mac.json")) {
      for (const entry of group.shortcuts ?? []) {
        const shortcut = byCommand.get(entry.command);
        if (!shortcut) {
          warnings.push(
            `shortcuts_mac.json: ${entry.command} has no default entry`,
          );
          continue;
        }
        shortcut.macSequences = entry.sequences ?? [];
      }
    }
  }

  return { shortcuts, warnings };
}
