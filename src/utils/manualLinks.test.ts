import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  assertManualLinks,
  findBadManualLinks,
  type ManualLinkEntry,
} from "./manualLinks";

const page = (id: string, body = "", draft = false): ManualLinkEntry => ({
  id,
  draft,
  body,
});

describe("findBadManualLinks", () => {
  it("accepts links to published pages, with anchors and trailing slashes", () => {
    const entries = [
      page("a", "See [B](/manual/b#part) and [B again](/manual/b/)."),
      page("b"),
    ];
    expect(findBadManualLinks(entries)).toEqual([]);
  });

  it("flags a published page linking to a draft", () => {
    const entries = [
      page("a", "intro\n\n- [Cloud](/manual/preferences/cloud)"),
      page("preferences/cloud", "", true),
    ];
    expect(findBadManualLinks(entries)).toEqual([
      {
        file: "a",
        link: "[Cloud](/manual/preferences/cloud)",
        target: "/manual/preferences/cloud",
        reason: "draft",
      },
    ]);
  });

  it("flags a link to a page that doesn't exist", () => {
    const [bad] = findBadManualLinks([page("a", "[x](/manual/nope)")]);
    expect(bad.reason).toBe("missing");
  });

  it("ignores links inside drafts, and allows extra routes", () => {
    const entries = [
      page("draft", "[x](/manual/nope)", true),
      page("a", "[Shortcuts](/manual/shortcuts) [Home](/manual)"),
    ];
    expect(findBadManualLinks(entries, ["", "shortcuts"])).toEqual([]);
  });

  it("assertManualLinks names the file and target", () => {
    expect(() => assertManualLinks([page("a", "[x](/manual/gone)")])).toThrow(
      "a: [x](/manual/gone) → /manual/gone doesn't exist",
    );
  });
});

/*
  The same rule the build enforces, run over the real manual so it fails
  locally before anyone waits on a Netlify build. Frontmatter is parsed
  only for `draft`; ids follow the glob loader (path minus extension,
  with a trailing /index dropped).
*/
describe("the manual", () => {
  it("has no published page linking to a draft or missing page", () => {
    const root = path.join(import.meta.dir, "../content/manual");
    const files = readdirSync(root, {
      recursive: true,
      encoding: "utf8",
    }).filter((f) => /\.mdx?$/.test(f));
    const entries = files.map((f) => {
      const text = readFileSync(path.join(root, f), "utf8");
      const fm = text.match(/^---\n([\s\S]*?)\n---\n?/);
      const id = f
        .replace(/\.mdx?$/, "")
        .split(path.sep)
        .join("/")
        .replace(/\/index$/, "");
      return {
        id,
        filePath: `src/content/manual/${f}`,
        draft: /^draft:\s*true\s*$/m.test(fm?.[1] ?? ""),
        body: fm ? text.slice(fm[0].length) : text,
      };
    });
    const pagesDir = path.join(import.meta.dir, "../pages/manual");
    const siblingRoutes = readdirSync(pagesDir)
      .filter((f) => f.endsWith(".astro") && !f.startsWith("["))
      .map((f) => f.slice(0, -".astro".length));

    expect(() =>
      assertManualLinks(entries, ["", ...siblingRoutes]),
    ).not.toThrow();
  });
});
