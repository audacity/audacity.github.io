/**
 * Small helpers for scanning the handful of stereotyped C++ files the
 * extractor reads. These are idiom-level scanners for those specific files,
 * not a C++ parser — anything they cannot resolve must be reported loudly
 * by the caller, never dropped.
 */

/**
 * Given source text and the index of an opening "(", returns the substring
 * up to (not including) its balanced closing ")", ignoring parens inside
 * double-quoted string literals. Returns null if unbalanced.
 */
export function captureParens(text: string, openIndex: number): string | null {
  if (text[openIndex] !== "(") return null;
  let depth = 0;
  let inString = false;
  for (let i = openIndex; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return text.slice(openIndex + 1, i);
    }
  }
  return null;
}

/** Like captureParens but for a "{ … }" block starting at openIndex. */
export function captureBraces(text: string, openIndex: number): string | null {
  if (text[openIndex] !== "{") return null;
  let depth = 0;
  let inString = false;
  for (let i = openIndex; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return text.slice(openIndex + 1, i);
    }
  }
  return null;
}

/**
 * Splits a C++ argument list on top-level commas (commas inside nested
 * parens/braces/strings don't split). Angle brackets are deliberately not
 * treated as nesting: `->` arrows are everywhere in these sources, template
 * arguments in split positions are not.
 */
export function splitArgs(argText: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let inString = false;
  let start = 0;
  for (let i = 0; i < argText.length; i++) {
    const c = argText[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "(" || c === "{") depth++;
    else if (c === ")" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      args.push(argText.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = argText.slice(start).trim();
  if (last) args.push(last);
  return args;
}

/** Extracts the user-facing text of a TranslatableString("ctx", "text") expression. */
export function translatableText(expr: string): string | null {
  const m = expr.match(
    /TranslatableString(?:::untranslatable)?\s*\(\s*(?:"(?:[^"\\]|\\.)*"\s*,\s*)?"((?:[^"\\]|\\.)*)"/,
  );
  return m ? unescapeCpp(m[1]) : null;
}

/**
 * Collects `static const ActionQuery NAME("action://…")` / `static const
 * ActionCode NAME("…")` file-level constants into a name → value map.
 */
export function collectActionConstants(source: string): Map<string, string> {
  const constants = new Map<string, string>();
  for (const m of source.matchAll(
    /(?:static\s+)?const\s+(?:[\w:]+::)?Action(?:Query|Code)\s+(\w+)\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)/g,
  )) {
    constants.set(m[1], unescapeCpp(m[2]));
  }
  return constants;
}

/**
 * Collects Audacity 4.1's command constants, declared in each module's
 * `*commands.h` as
 *   inline static const muse::rcommand::Command NAME("command://…");
 * into a name → URI map. Names are unique across modules in practice;
 * menus refer to them namespace-qualified (`trackedit::NAME`), which
 * callers strip before lookup.
 */
export function collectCommandConstants(source: string): Map<string, string> {
  const constants = new Map<string, string>();
  for (const m of source.matchAll(
    /\bconst\s+(?:[\w:]+::)?Command\s+(\w+)\s*\(\s*"([^"]+)"\s*\)/g,
  )) {
    constants.set(m[1], m[2]);
  }
  return constants;
}

export type TypedCommand = {
  code: string;
  title: string;
  description: string | null;
  availability: string | null;
};

/**
 * Collects Audacity 4.1's typed commands, structs whose `cprop_decl`
 * members carry the command's URI and texts:
 *
 *   struct PlayFromStartCommand {
 *       cprop_decl id = muse::rcommand::Command("command://playback/play-from-start");
 *       cprop_decl title = muse::MnemonicString(muse::TranslatableString("command", "Play from start"));
 *       cprop_decl description = muse::TranslatableString("command_description", "…");
 *       cprop_decl availabilities = muse::rcommand::Availability::Internal | …;
 *   };
 *
 * Registers list them as `makeCommandInfo<PlayFromStartCommand>()`.
 */
export function collectTypedCommands(
  source: string,
): Map<string, TypedCommand> {
  const commands = new Map<string, TypedCommand>();
  const text = stripLineComments(source);
  for (const m of text.matchAll(/\bstruct\s+(\w+)\s*\{/g)) {
    const body = captureBraces(text, m.index + m[0].length - 1);
    if (body === null) continue;
    const id = body.match(/cprop_decl\s+id\s*=[^;]*?Command\s*\(\s*"([^"]+)"/);
    if (!id) continue;
    const prop = (name: string) =>
      body.match(new RegExp(`cprop_decl\\s+${name}\\s*=([^;]*);`))?.[1] ?? null;
    const title = translatableText(prop("title") ?? "");
    if (title === null) continue;
    const description = translatableText(prop("description") ?? "");
    const availability =
      (prop("availabilities") ?? "")
        .match(/Availability::\w+/g)
        ?.map((a) => a.split("::")[1])
        .join("|") || null;
    commands.set(m[1], {
      code: id[1],
      title,
      description: description && description !== title ? description : null,
      availability,
    });
  }
  return commands;
}

/** Drops `//` line comments outside string literals. */
export function stripLineComments(source: string): string {
  return source
    .split("\n")
    .map((line) => {
      let inString = false;
      for (let i = 0; i < line.length - 1; i++) {
        const c = line[i];
        if (inString) {
          if (c === "\\") i++;
          else if (c === '"') inString = false;
        } else if (c === '"') inString = true;
        else if (c === "/" && line[i + 1] === "/") return line.slice(0, i);
      }
      return line;
    })
    .join("\n");
}

export function unescapeCpp(s: string): string {
  return s.replace(/\\(["\\'])/g, "$1");
}

/** True when the occurrence at `index` sits on a `//`-commented line. */
export function isCommentedOut(text: string, index: number): boolean {
  const lineStart = text.lastIndexOf("\n", index) + 1;
  return /^\s*\/\//.test(text.slice(lineStart, index));
}
