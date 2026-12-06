import { describe, expect, it } from "vite-plus/test";

import { compareSemverVersions, compareT3Versions, satisfiesSemverRange } from "./semver.ts";

describe("semver helpers", () => {
  it("matches supported range groups", () => {
    const range = "^22.16 || ^23.11 || >=24.10";

    expect(satisfiesSemverRange("22.16.0", range)).toBe(true);
    expect(satisfiesSemverRange("23.11.1", range)).toBe(true);
    expect(satisfiesSemverRange("24.10.0", range)).toBe(true);
    expect(satisfiesSemverRange("22.15.9", range)).toBe(false);
    expect(satisfiesSemverRange("23.10.9", range)).toBe(false);
    expect(satisfiesSemverRange("24.9.9", range)).toBe(false);
  });

  it("compares shorthand versions numerically instead of lexically", () => {
    expect(compareSemverVersions("20", "9")).toBeGreaterThan(0);
    expect(compareSemverVersions("18", "18.0.0")).toBe(0);
  });

  it("compares prerelease versions before stable versions", () => {
    expect(compareSemverVersions("1.0.0-Z", "1.0.0-a")).toBeLessThan(0);
    expect(compareSemverVersions("1.0.0-alpha-1", "1.0.0-alpha1")).toBeLessThan(0);
    expect(compareSemverVersions("1.0.0-9007199254740992", "1.0.0-9007199254740993")).toBeLessThan(
      0,
    );
    expect(compareSemverVersions("2.1.111-beta.1", "2.1.111")).toBeLessThan(0);
  });

  it("supports comparison comparators", () => {
    expect(satisfiesSemverRange("24.9.0", ">=24.0 <24.10")).toBe(true);
    expect(satisfiesSemverRange("24.10.0", ">=24.0 <24.10")).toBe(false);
    for (const gap of [" ", "\t", "\n"]) {
      const range = `>=${gap}24.0 <${gap}24.10`;
      expect(satisfiesSemverRange("24.9.0", range)).toBe(true);
      expect(satisfiesSemverRange("24.10.0", range)).toBe(false);
      expect(satisfiesSemverRange("22.16.0", `^${gap}22.16 || >=${gap}24.10`)).toBe(true);
    }
  });

  it("honors caret range upper bounds for zero-major versions", () => {
    expect(satisfiesSemverRange("0.5.0", "^0")).toBe(true);
    expect(satisfiesSemverRange("0.0.4", "^0.0")).toBe(true);
    expect(satisfiesSemverRange("1.0.0", "^0")).toBe(false);
    expect(satisfiesSemverRange("0.1.0", "^0.0")).toBe(false);
    expect(satisfiesSemverRange("0.2.3", "^0.2.3")).toBe(true);
    expect(satisfiesSemverRange("0.2.9", "^0.2.3")).toBe(true);
    expect(satisfiesSemverRange("0.3.0", "^0.2.3")).toBe(false);
    expect(satisfiesSemverRange("0.5.0", "^0.2.3")).toBe(false);
    expect(satisfiesSemverRange("0.0.3", "^0.0.3")).toBe(true);
    expect(satisfiesSemverRange("0.0.4", "^0.0.3")).toBe(false);
    expect(satisfiesSemverRange("0.0.0", "^0.0.0")).toBe(true);
    expect(satisfiesSemverRange("0.0.1", "^0.0.0")).toBe(false);
  });

  it("keeps the range checker stringifiable and executable as plain JavaScript", () => {
    const source = satisfiesSemverRange.toString();
    const recreated = Function(`return (${source});`)() as typeof satisfiesSemverRange;

    expect(source).toContain("function satisfiesSemverRange");
    expect(source).not.toContain(": string");
    expect(source).not.toContain(": boolean");
    expect(recreated("0.5.0", "^0")).toBe(true);
    expect(recreated("0.0.4", "^0.0")).toBe(true);
    expect(recreated("24.10.0", ">=24.10")).toBe(true);
    expect(recreated("24.10.0+vendor.1", ">=24.10")).toBe(true);
    expect(recreated("24.10.0+vendor..1", ">=24.10")).toBe(false);
    expect(recreated("24.9.9+vendor.1", ">=24.10")).toBe(false);
    expect(recreated("24.9.9", ">=24.10")).toBe(false);
  });
});

describe("compareT3Versions", () => {
  // Ascending; each entry is strictly newer than the one before it.
  const ordered = [
    "0.1.13",
    "0.1.13-rev.1",
    "0.1.13-rev.2",
    "0.1.14-nightly.20261205.5748",
    "0.1.14-preview.20261206.1",
    "0.1.14",
    "0.1.14-rev.1",
    "0.1.14-rev.2",
    "0.1.14-rev.10",
    "0.1.15-nightly.20261210.1",
    "0.1.15",
    "1.0.0-rev.1",
  ];
  const sign = (value: number) => Math.sign(value) + 0;

  it("orders fork revisions after the release they follow and before the next one", () => {
    for (const [i, left] of ordered.entries()) {
      for (const [j, right] of ordered.entries()) {
        expect(sign(compareT3Versions(left, right)), `${left} vs ${right}`).toBe(sign(i - j));
      }
    }
  });

  it("is a total order: reflexive, antisymmetric and transitive", () => {
    const shuffled = [...ordered].reverse();
    shuffled.push("0.1.14-rev.1", "v0.1.14-rev.1", "0.1.14+build.7", "0.1.14-rev.x");
    for (const a of shuffled) {
      expect(compareT3Versions(a, a)).toBe(0);
      for (const b of shuffled) {
        expect(sign(compareT3Versions(a, b)) + sign(compareT3Versions(b, a))).toBe(0);
        for (const c of shuffled) {
          if (compareT3Versions(a, b) <= 0 && compareT3Versions(b, c) <= 0) {
            expect(compareT3Versions(a, c), `${a} <= ${b} <= ${c}`).toBeLessThanOrEqual(0);
          }
        }
      }
    }
  });

  it.each([
    ["0.1.14-rev.1", "0.1.14-rev.1", 0],
    ["v0.1.14-rev.1", "0.1.14-rev.1", 0],
    ["0.1.14-rev.1+build.3", "0.1.14-rev.1", 0],
    ["0.1.14+build.3", "0.1.14", 0],
    ["0.1.14-rev.1", "0.1.14", 1],
    ["0.1.14-rev.10", "0.1.14-rev.9", 1],
    ["0.1.15", "0.1.14-rev.99", 1],
    // Only exactly `rev.<digits>` is a fork revision; anything else stays a semver prerelease.
    ["0.1.14-rev.1.2", "0.1.14", -1],
    ["0.1.14-rev", "0.1.14", -1],
    ["0.1.14-rev.x", "0.1.14", -1],
    ["0.1.14-revision.1", "0.1.14", -1],
    ["0.1.14-alpha.1", "0.1.14-beta.1", -1],
  ])("%s vs %s -> %i", (left, right, expected) => {
    expect(sign(compareT3Versions(left, right))).toBe(expected);
  });

  it("disagrees with plain semver only where a fork revision is involved", () => {
    expect(compareSemverVersions("0.1.14-rev.1", "0.1.14")).toBeLessThan(0);
    expect(compareSemverVersions("0.1.14-nightly.20261205.5748", "0.1.14")).toBeLessThan(0);
    expect(compareT3Versions("0.1.14-nightly.20261205.5748", "0.1.14")).toBeLessThan(0);
  });
});
