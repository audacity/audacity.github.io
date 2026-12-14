import type { Au4Action } from "./types";
import {
  type TypedCommand,
  captureBraces,
  splitArgs,
  stripLineComments,
  translatableText,
} from "./cpp-utils";

/**
 * Parses one of Audacity 4.1's `*commandsregister.cpp` files. Each holds a
 * `std::vector<CommandInfo>` of stereotyped blocks:
 *
 *   CommandInfo{
 *       TRACKEDIT_UNDO_COMMAND,
 *       TranslatableString("command", "Undo"),
 *       TranslatableString("command_description", "Undo the last action"),
 *       InputSchema(),
 *       Decoration(IconCode::Code::UNDO),
 *       Availability::All
 *   },
 *
 * The command is a `Command NAME("command://…")` constant declared in the
 * module's `*commands.h`, so the caller passes every known constant in.
 *
 * Registers also list typed commands as `makeCommandInfo<T>()`, where T is
 * a struct carrying the URI and texts (see collectTypedCommands); the caller
 * passes those in as `typedCommands`.
 *
 * One shape is skipped on purpose: blocks whose first argument is a call
 * (`makeMacroRunCommand(macro.name)` builds one command per user macro at
 * runtime). Every other entry must end up parsed or in `warnings`: a
 * silent drop would falsify the audit.
 */
export function parseCommandsRegister(
  source: string,
  module: string,
  constants: Map<string, string>,
  typedCommands: Map<string, TypedCommand> = new Map(),
): { actions: Au4Action[]; warnings: string[] } {
  const actions: Au4Action[] = [];
  const warnings: string[] = [];
  const text = stripLineComments(source);

  for (const m of text.matchAll(/\bmakeCommandInfo\s*<\s*([\w:]+)\s*>\s*\(/g)) {
    const name = m[1].split("::").pop()!;
    const typed = typedCommands.get(name);
    if (!typed) {
      warnings.push(`${module}: unresolved typed command: ${m[1]}`);
      continue;
    }
    actions.push({ ...typed, module });
  }

  for (const m of text.matchAll(/\bCommandInfo\s*\{/g)) {
    const body = captureBraces(text, m.index + m[0].length - 1);
    if (body === null) {
      warnings.push(`${module}: unbalanced CommandInfo{ at index ${m.index}`);
      continue;
    }
    const args = splitArgs(body);
    const first = args[0] ?? "";
    if (/\(/.test(first)) continue; // runtime-built command, see above

    const name = first.split("::").pop()!;
    const code = constants.get(name);
    if (!code) {
      warnings.push(`${module}: unresolved command constant: ${first}`);
      continue;
    }
    const title = args[1] ? translatableText(args[1]) : null;
    if (title === null) {
      warnings.push(`${module}: no title parsed for command ${code}`);
      continue;
    }
    const description = args[2] ? translatableText(args[2]) : null;
    const availability =
      args.find((a) => /^Availability::/.test(a))?.split("::")[1] ?? null;

    actions.push({
      code,
      module,
      title,
      description: description && description !== title ? description : null,
      availability,
    });
  }

  return { actions, warnings };
}
