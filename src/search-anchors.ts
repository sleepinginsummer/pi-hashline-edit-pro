import { resolve } from "node:path";
import { formatAnchorReclaimNotice, ownerOf, takeReclaimedPaths, withAnchorSession, type AnchorSessionContext } from "./anchor-registry.ts";
import { ANCHOR_POOL_EXHAUSTED_PREFIX } from "./constants.ts";
import { tryReadNormFile } from "./file-reader.ts";
import { MAX_HASH_LINES } from "./hashline/index.ts";
import { serveRows } from "./served.ts";
import { abortIf, visLines } from "./utils.ts";

type SearchRow = { line: number; text: string; anchor?: string };
type SearchFile = { path: string; lines: SearchRow[] };

export function serveSearchAnchors(
  ctx: AnchorSessionContext & { cwd: string },
  files: SearchFile[],
  signal?: AbortSignal,
): Promise<string | undefined> {
  return withAnchorSession(ctx, async () => {
    const verified = new Map<SearchRow, string>();
    for (const file of files) {
      abortIf(signal);
      const path = resolve(ctx.cwd, file.path);
      const norm = await tryReadNormFile(path, ctx.cwd, {
        maxLines: MAX_HASH_LINES, noPersist: true, signal,
      }).catch((error: unknown) => {
        if (error instanceof Error && error.message.startsWith(ANCHOR_POOL_EXHAUSTED_PREFIX)) return undefined;
        throw error;
      });
      if (!norm || norm.hadUtf8DecodeErrors || norm.endingSeparators.includes("\r")) continue;
      const lines = visLines(norm.normalized);
      const hashes: string[] = [];
      for (const row of file.lines) {
        const index = row.line - 1;
        const text = lines[index];
        const anchor = norm.fileHashes[index];
        if (text === undefined || !anchor) continue;
        const exact = row.text === text || (index === 0 && row.text === norm.bom + text);
        if (!exact) continue;
        row.text = text;
        row.anchor = anchor;
        verified.set(row, norm.absolutePath);
        hashes.push(anchor);
      }
      if (hashes.length) serveRows(norm.absolutePath, norm.fileHashes, lines, hashes);
    }
    abortIf(signal);
    for (const [row, path] of verified) {
      if (!row.anchor || ownerOf(row.anchor)?.path !== path) delete row.anchor;
    }
    return formatAnchorReclaimNotice(takeReclaimedPaths());
  });
}
