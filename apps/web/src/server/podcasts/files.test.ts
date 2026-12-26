import { describe, expect, it } from "vitest";
import { canonicalFile } from "./files";

describe("signed file addresses", () => {
  // CodeRabbit, 27 Nov: each written form of one width was its own fetch and resize.
  it("gives a cover one address per width, however the width is written", () => {
    const canonical = (w: string) =>
      canonicalFile(["u", "s", "w"])(new URLSearchParams({ u: "a", w }));
    for (const w of ["0256", "0000256", "256.0", "0x100", " 256"]) {
      expect(canonical(w)).toEqual({ query: "u=a&w=256" });
    }
    for (const w of ["257", "", "1e9"]) expect(canonical(w)).toHaveProperty("error");
  });
});
