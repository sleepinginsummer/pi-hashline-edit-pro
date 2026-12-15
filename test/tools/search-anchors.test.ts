import { readFile, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import register from "../../index";
import { serveSearchAnchors } from "../../src/search-anchors";
import { makePiStub, setupIntegrationTest, withTempFile } from "../support/fixtures";

function searchFile(path: string, ...texts: string[]) {
  return { path, lines: texts.map((text, i): { line: number; text: string; anchor?: string } => ({ line: i + 1, text })) };
}

describe("搜索结果的 hashline 锚点", () => {
  it("事件提供当前会话的锚点，保留 BOM、缩进与换行，原有 grep 仍可用", async () => {
    await withTempFile("search.ts", "\uFEFFone\r\n  two\r\n", async ({ cwd, path }) => {
      const { pi, handlers, getTool } = makePiStub(["read", "grep", "replace", "grep_ff"]);
      const bus = new Map<string, (provide: (fn: typeof serveSearchAnchors) => void) => void>();
      pi.events = { on: bus.set.bind(bus) };
      register(pi);
      const ctx = { cwd, sessionManager: { getSessionId: () => "search-test" } };
      await handlers.get("session_start")!({}, ctx);
      let serve: typeof serveSearchAnchors | undefined;
      bus.get("pi-hashline-edit-pro:search-anchors:v1")!(fn => { serve = fn; });
      expect(serve).toBeDefined();
      const file = searchFile("search.ts", "\uFEFFone", "  two");
      await serve!(ctx, [file]);
      const [head, match] = file.lines;
      expect(head.anchor).toMatch(/^[a-z]{5}$/);
      expect(head.text).toBe("one");
      expect(match.anchor).toMatch(/^[a-z]{5}$/);
      const edit = await getTool("replace").execute("edit", {
        remove_from: match.anchor, remove_to: match.anchor, text: "  changed",
      }, undefined, undefined, ctx);
      expect(edit.structuredContent.ok).toBe(true);
      expect(await readFile(path, "utf8")).toBe("\uFEFFone\r\n  changed\r\n");
      const original = await getTool("grep").execute("grep", { path, pattern: "one" }, undefined, undefined, ctx);
      expect(original.structuredContent.results[0].lines[0].anchor).toBe(head.anchor);
      await handlers.get("session_shutdown")!({}, ctx);
    });
  });

  it("拒绝截短、空白不一致、越界和已消失的搜索行", async () => {
    await withTempFile("sample.ts", "alpha suffix\n  beta\ngamma\n", async ({ cwd }) => {
      const { ctx } = setupIntegrationTest(cwd);
      const file = searchFile("sample.ts", "alpha", "beta", "gamma", "extra");
      const missing = searchFile("missing.ts", "gone");
      await serveSearchAnchors(ctx, [file, missing]);
      expect(file.lines.map(row => row.anchor)).toEqual([undefined, undefined, expect.stringMatching(/^[a-z]{5}$/), undefined]);
      expect(missing.lines[0].anchor).toBeUndefined();
    });
  });

  it("另一会话不能凭搜索锚点写入，原行变动后本会话也不能写入", async () => {
    await withTempFile("sample.ts", "before\n", async ({ cwd, path }) => {
      const { editTool } = setupIntegrationTest(cwd);
      const context = (id: string) => ({ cwd, sessionManager: { getSessionId: () => id } });
      const file = searchFile(path, "before");
      await serveSearchAnchors(context("a"), [file]);
      const anchor = file.lines[0].anchor;
      expect(anchor).toBeDefined();
      const edit = (id: string) => editTool.execute(id, {
        remove_from: anchor, remove_to: anchor, text: "wrong",
      }, undefined, undefined, context(id));
      expect((await edit("b")).isError).toBe(true);
      expect(await readFile(path, "utf8")).toBe("before\n");
      await writeFile(path, "external\n");
      expect((await edit("a")).isError).toBe(true);
      expect(await readFile(path, "utf8")).toBe("external\n");
    });
  });
});
