import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { anchorFor, getText, setupIntegrationTest, toolError, useTestHome, withTempDir } from "../support/fixtures";
import { getTransferGuard, type TransferGuard } from "../../src/transfer-guard";

useTestHome();

type Handler = (data: unknown) => void;

function fakeBus() {
  const listeners = new Map<string, Set<Handler>>();
  return {
    on(channel: string, handler: Handler) {
      const set = listeners.get(channel) ?? new Set<Handler>();
      set.add(handler);
      listeners.set(channel, set);
      return () => set.delete(handler);
    },
    emit(channel: string, data: unknown) {
      for (const handler of [...(listeners.get(channel) ?? [])]) handler(data);
    },
  };
}

describe("Hashline copy/move 同会话提交前检测回调", () => {
  it("Hashline 通过 pi.events 取回回调并交给调用前的真实源行", async () => {
    const bus = fakeBus();
    const seen: Array<{ ctx: unknown; info: unknown }> = [];
    const guard: TransferGuard = (ctx, info) => {
      seen.push({ ctx, info });
      return undefined;
    };
    bus.on("pi-secret-vault:transfer-guard:v1", (provide) => {
      if (typeof provide === "function") provide(guard);
    });
    const pi = { events: bus } as any;
    let received: unknown;
    bus.emit("pi-secret-vault:transfer-guard:v1", (candidate: unknown) => {
      received = candidate;
    });
    expect(received).toBe(guard);
    expect(getTransferGuard(pi)).toBe(guard);
    expect(seen).toEqual([]);
  });

  it("跨文件提交前把真实源行交给回调；返回原因阻止，同文件与抛错边界正确", async () => {
    await withTempDir("transfer-guard-", async (dir) => {
      const sourcePath = join(dir, "source.txt");
      const destPath = join(dir, "dest.txt");
      const originalSource = "alpha\nbeta\ngamma\ndelta\n";
      const originalDest = "one\ntwo\nthree\n";
      await writeFile(sourcePath, originalSource, "utf-8");
      await writeFile(destPath, originalDest, "utf-8");

      const { pi, ctx, readTool, getTool } = setupIntegrationTest(dir);
      const bus = fakeBus();
      (pi as any).events = bus;
      const sourceText = getText(await readTool.execute("rs", { path: "source.txt" }, undefined, undefined, ctx));
      const destText = getText(await readTool.execute("rd", { path: "dest.txt" }, undefined, undefined, ctx));
      const beta = anchorFor(sourceText, "beta");
      const gamma = anchorFor(sourceText, "gamma");
      const two = anchorFor(destText, "two");

      const calls: Array<{ ctx: unknown; info: any }> = [];
      let decision: string | undefined | (() => never) = "blocked-by-test-guard";
      const guard: TransferGuard = (callCtx, info) => {
        calls.push({ ctx: callCtx, info });
        if (typeof decision === "function") return decision();
        return decision;
      };
      bus.on("pi-secret-vault:transfer-guard:v1", (provide) => {
        if (typeof provide === "function") provide(guard);
      });

      const copyArgs = { source_from: beta, source_to: gamma, anchor: two, direction: "after" as const };
      const blocked = await toolError(() => getTool("copy").execute("c1", copyArgs, undefined, undefined, ctx));
      expect(blocked).toContain("blocked-by-test-guard");
      expect(calls).toHaveLength(1);
      expect(calls[0]!.ctx).toBe(ctx);
      expect(calls[0]!.info.sourcePath).toContain("source.txt");
      expect(calls[0]!.info.destinationPath).toContain("dest.txt");
      expect(calls[0]!.info.sourceLines).toEqual(["beta", "gamma"]);
      expect(await readFile(destPath, "utf-8")).toBe(originalDest);
      expect(await readFile(sourcePath, "utf-8")).toBe(originalSource);

      decision = () => {
        throw new Error("should not run for same-file transfer");
      };
      const same = { source_from: beta, source_to: gamma, anchor: beta, direction: "after" as const };
      const delta = anchorFor(sourceText, "delta");
      await getTool("copy").execute("c2", { ...same, anchor: delta }, undefined, undefined, ctx);
      expect(calls).toHaveLength(1);
      expect(await readFile(sourcePath, "utf-8")).toBe("alpha\nbeta\ngamma\ndelta\nbeta\ngamma\n");

      decision = undefined;
      await getTool("move").execute("m1", { source_from: beta, source_to: gamma, anchor: two, direction: "after" }, undefined, undefined, ctx);
      expect(calls).toHaveLength(2);
      expect(calls[1]!.info.sourceLines).toEqual(["beta", "gamma"]);
      expect(await readFile(destPath, "utf-8")).toBe("one\ntwo\nbeta\ngamma\nthree\n");
      expect(await readFile(sourcePath, "utf-8")).toBe("alpha\ndelta\nbeta\ngamma\n");

      decision = () => {
        throw new Error("boom");
      };
      const freshSource = getText(await readTool.execute("rs2", { path: "source.txt" }, undefined, undefined, ctx));
      const freshDest = getText(await readTool.execute("rd2", { path: "dest.txt" }, undefined, undefined, ctx));
      const freshAlpha = anchorFor(freshSource, "alpha");
      const freshOne = anchorFor(freshDest, "one");
      const before = await readFile(destPath, "utf-8");
      const failed = await toolError(() =>
        getTool("copy").execute(
          "c3",
          { source_from: freshAlpha, source_to: freshAlpha, anchor: freshOne, direction: "after" },
          undefined,
          undefined,
          ctx,
        ),
      );
      expect(failed).toContain("pi-secret: copy/move credential check failed closed");
      expect(await readFile(destPath, "utf-8")).toBe(before);
    });
  });

  it("没有登记回调时普通跨文件 copy 不受影响", async () => {
    await withTempDir("transfer-guard-none-", async (dir) => {
      const sourcePath = join(dir, "a.txt");
      const destPath = join(dir, "b.txt");
      await writeFile(sourcePath, "alpha\nbeta\n", "utf-8");
      await writeFile(destPath, "one\n", "utf-8");
      const { ctx, readTool, getTool } = setupIntegrationTest(dir);
      const aText = getText(await readTool.execute("ra", { path: "a.txt" }, undefined, undefined, ctx));
      const bText = getText(await readTool.execute("rb", { path: "b.txt" }, undefined, undefined, ctx));
      const alpha = anchorFor(aText, "alpha");
      const one = anchorFor(bText, "one");
      await getTool("copy").execute("c1", { source_from: alpha, source_to: alpha, anchor: one, direction: "after" }, undefined, undefined, ctx);
      expect(await readFile(destPath, "utf-8")).toBe("one\nalpha\n");
    });
  });
});
