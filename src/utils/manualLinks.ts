/*
  Published manual pages must only link to published manual pages.

  Before the 4.0 launch, three pages were set to draft and nothing
  noticed that published pages still linked to them, so those links
  went to a 404 for months (audacity.github.io#149). A draft page is
  never built, so neither Astro nor the browser flags a link to one.

  The manual route calls assertManualLinks from getStaticPaths, so a
  bad link fails the build (Netlify is this site's CI). The message
  names the file and quotes the link, so it can be found by search.
*/

export interface ManualLinkEntry {
  id: string;
  filePath?: string;
  draft: boolean;
  body: string;
}

export interface BadManualLink {
  file: string;
  link: string;
  target: string;
  reason: "draft" | "missing";
}

const LINK = /\[([^\]]*)\]\(\/manual\/?([^)\s#?]*)[^)]*\)/g;

export function findBadManualLinks(
  entries: ManualLinkEntry[],
  extraRoutes: string[] = [],
): BadManualLink[] {
  const published = new Set(entries.filter((e) => !e.draft).map((e) => e.id));
  const drafts = new Set(entries.filter((e) => e.draft).map((e) => e.id));
  const routes = new Set([...published, ...extraRoutes]);

  const bad: BadManualLink[] = [];
  for (const entry of entries) {
    if (entry.draft) continue;
    for (const match of entry.body.matchAll(LINK)) {
      const target = match[2].replace(/\/+$/, "");
      if (routes.has(target)) continue;
      bad.push({
        file: entry.filePath ?? entry.id,
        link: match[0],
        target: `/manual/${target}`,
        reason: drafts.has(target) ? "draft" : "missing",
      });
    }
  }
  return bad;
}

export function assertManualLinks(
  entries: ManualLinkEntry[],
  extraRoutes: string[] = [],
): void {
  const bad = findBadManualLinks(entries, extraRoutes);
  if (bad.length === 0) return;
  const lines = bad.map(
    (b) =>
      `  ${b.file}: ${b.link} → ${b.target} ` +
      (b.reason === "draft"
        ? "is a draft page, so it isn't published"
        : "doesn't exist"),
  );
  throw new Error(
    `Published manual pages link to pages that aren't published:\n` +
      `${lines.join("\n")}\n` +
      `Point each link at a published page or remove it, or publish the target.`,
  );
}
