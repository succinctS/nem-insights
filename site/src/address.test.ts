import { describe, expect, it } from "vitest";
import { read, write, type Address } from "./address";
import type { Model } from "./model";

const model = { start: Date.parse("2026-12-01T00:00:00Z"), length: 7 * 288 } as Model;
const start: Address = { view: "market", region: "VIC1", span: { from: 0, to: 288 }, spike: null };

describe("address", () => {
  it("survives a round trip", () => {
    const there: Address = { view: "spikes", region: "SA1", span: { from: 288, to: 294 }, spike: "SA1-2026-12-02T00:10:00" };
    expect(write(there, model)).toBe("#spikes/SA1/2026-12-02T00:00/2026-12-02T00:30/SA1-2026-12-02T00:10:00");
    expect(read(write(there, model), model, start)).toEqual(there);
  });

  it("falls back for anything missing, unknown or outside the data", () => {
    expect(read("", model, start)).toEqual(start);
    expect(read("#nonsense/XX/2020-01-01T00:00/2020-01-02T00:00", model, start)).toEqual(start);
    expect(read("#network/SA1", model, start)).toEqual({ ...start, view: "network", region: "SA1" });
  });
});
