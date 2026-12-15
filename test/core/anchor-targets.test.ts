import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import register from "../../index";
import {
  resolveAnchorPathsForScope,
  sessionKeyForScope,
} from "../../src/anchor-registry";
import { normalizeAnchorRef } from "../../src/anchor-ref";
import { anchorFor, getText, makeFakePiRegistry, withTempDir } from "../support/fixtures";

function sessionContext(cwd: string, sessionFile: string) {
  return {
    cwd,
    ui: { notify() {} },
    sessionManager: {
      getSessionFile: () => sessionFile,
      getSessionId: () => sessionFile,
    },
  } as any;
}

describe("锚点引用归一化", () => {
  it.each([
    ["abcde", "abcde"],
    ["  ABCDE  ", "abcde"],
    ["'abcde'", "abcde"],
    ['"abcde"', "abcde"],
    ["abcde│TOKEN=value", "abcde"],
    ["  abcde│TOKEN=value", "abcde"],
    ["+abcde│new line", "abcde"],
    ["-abcde│old line", "abcde"],
    [" 3:│ abcde│TOKEN=value", "abcde"],
    ["abcde (line 3)", "abcde"],
  ])("接受 %s", (raw, expected) => {
    expect(normalizeAnchorRef(raw)).toBe(expected);
  });

  it.each(["", "abcd", "abcdef", "{{sec:token}}", "abcdef│x extra", null, 42])("拒绝 %s", (raw) => {
    expect(normalizeAnchorRef(raw)).toBeUndefined();
  });
});

describe("按会话 scope 解析锚点真实归属", () => {
  it("裸锚点、整行锚点与路径不一致都按 registry 的真实文件判断", async () => {
    await withTempDir("pi-hashline-targets-", async (dir) => {
      const fileA = join(dir, "config", "app.env");
      const fileB = join(dir, "docs", "notes.md");
      const fileC = join(dir, "docs", "only-b.md");
      await mkdir(join(dir, "config"), { recursive: true });
      await mkdir(join(dir, "docs"), { recursive: true });
      await writeFile(fileA, "NAME=demo\nTOKEN=line-value\nEND\n");
      await writeFile(fileB, "one\ntwo\nthree\n");
      await writeFile(fileC, "only-in-session-b\n");

      const { pi, getTool } = makeFakePiRegistry();
      const providerListeners: Array<(provide: unknown) => void> = [];
      (pi as any).events = {
        on(channel: string, handler: (provide: unknown) => void) {
          if (channel === "pi-hashline-edit-pro:anchor-targets:v1") providerListeners.push(handler);
        },
      };
      register(pi);
      const sessionFile = join(dir, "session-a.jsonl");
      const ctxA = sessionContext(dir, sessionFile);
      const readTool = getTool("read");
      const readA = await readTool.execute("rA", { path: "config/app.env" }, undefined, undefined, ctxA);
      const textA = getText(readA);
      const tokenAnchor = anchorFor(textA, "TOKEN=");
      const readDest = await readTool.execute("rDest", { path: "docs/notes.md" }, undefined, undefined, ctxA);
      const destAnchor = anchorFor(getText(readDest), "two");
      const resolvedA = realpathSync(fileA);
      const resolvedB = realpathSync(fileB);
      const resolvedC = realpathSync(fileC);

      expect(sessionKeyForScope(sessionFile)).toHaveLength(24);
      for (const anchor of [
        tokenAnchor,
        tokenAnchor.toUpperCase(),
        `${tokenAnchor}│TOKEN=line-value`,
        `+${tokenAnchor}│TOKEN=line-value`,
        `-${tokenAnchor}│TOKEN=line-value`,
        ` 2:│ ${tokenAnchor}│TOKEN=line-value`,
      ]) {
        expect(resolveAnchorPathsForScope(sessionFile, [anchor])[0]).toEqual({ path: resolvedA });
      }

      let provider: { resolvePaths(scope: string, anchors: readonly unknown[]): Array<{ path: string } | undefined> } | undefined;
      for (const listener of providerListeners) listener((candidate: unknown) => { provider = candidate as typeof provider; });
      expect(providerListeners.length).toBeGreaterThan(0);
      expect(provider!.resolvePaths(sessionFile, [tokenAnchor])[0]).toEqual({ path: resolvedA });
      expect(provider!.resolvePaths("unrelated-session", [tokenAnchor])[0]).toBeUndefined();

      const sessionFileB = join(dir, "session-b.jsonl");
      const ctxB = sessionContext(dir, sessionFileB);
      const readC = await readTool.execute("rC", { path: "docs/only-b.md" }, undefined, undefined, ctxB);
      const anchorC = anchorFor(getText(readC), "only-in-session-b");
      expect(resolveAnchorPathsForScope(sessionFileB, [tokenAnchor])[0]).toBeUndefined();
      expect(resolveAnchorPathsForScope(sessionFile, [anchorC])[0]).toBeUndefined();
      expect(resolveAnchorPathsForScope(sessionFileB, [anchorC])[0]).toEqual({ path: resolvedC });

      expect(resolveAnchorPathsForScope(sessionFile, [tokenAnchor, destAnchor])).toEqual([
        { path: resolvedA },
        { path: resolvedB },
      ]);
      expect(resolveAnchorPathsForScope("", [tokenAnchor])).toEqual([undefined]);
      expect(resolveAnchorPathsForScope(sessionFile, ["abcde", "{{sec:token}}", null])).toEqual([undefined, undefined, undefined]);
    });
  });

  it("ephemeral 会话按 ephemeral:<sessionId> 解析，不落入其他会话", async () => {
    await withTempDir("pi-hashline-ephemeral-", async (dir) => {
      const file = join(dir, "sample.env");
      await writeFile(file, "TOKEN=sample-value\n");
      const { pi, getTool } = makeFakePiRegistry();
      register(pi);
      const ctx = {
        cwd: dir,
        ui: { notify() {} },
        sessionManager: { getSessionId: () => "ephemeral-test" },
      } as any;
      const read = await getTool("read").execute("r", { path: "sample.env" }, undefined, undefined, ctx);
      const anchor = anchorFor(getText(read), "TOKEN=");
      expect(sessionKeyForScope("ephemeral:ephemeral-test")).toBe("ephemeral:ephemeral-test");
      expect(resolveAnchorPathsForScope("ephemeral:ephemeral-test", [anchor])[0]).toEqual({ path: realpathSync(file) });
      expect(resolveAnchorPathsForScope("ephemeral:other", [anchor])[0]).toBeUndefined();
      expect(resolveAnchorPathsForScope(join(dir, "not-the-session.jsonl"), [anchor])[0]).toBeUndefined();
    });
  });
});
