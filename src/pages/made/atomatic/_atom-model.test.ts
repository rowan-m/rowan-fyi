import { describe, expect, test } from "vitest";
import {
  computeNeutrons,
  createAtomState,
  getNeighborIndices,
  resolveElementIndex,
  stepAtomElectrons,
  TWO_PI,
} from "./_atom-model";
import { ELEMENTS } from "./_elements";

describe("atomatic shared atom model", () => {
  test("contains all 109 periodic table elements", () => {
    expect(ELEMENTS).toHaveLength(109);
    expect(ELEMENTS[0].tag).toBe("hydrogen");
    expect(ELEMENTS[108].tag).toBe("meitnerium");
  });

  test("resolves unknown and mixed-case ?e= params safely without crashing", () => {
    expect(resolveElementIndex(null)).toBe(0);
    expect(resolveElementIndex("Hydrogen")).toBe(0);
    expect(resolveElementIndex("CARBON")).toBe(5);
    expect(resolveElementIndex("unobtainium")).toBe(0);
  });

  test("computes rounded neutron counts (0 for Hydrogen, 6 for Carbon)", () => {
    expect(computeNeutrons(1, 1.01)).toBe(0);
    expect(computeNeutrons(2, 4.0)).toBe(2);
    expect(computeNeutrons(6, 12.01)).toBe(6);
    expect(computeNeutrons(7, 14.01)).toBe(7);
  });

  test("wraps neighbor indices cleanly at endpoints", () => {
    expect(getNeighborIndices(0, 109)).toEqual({ prevIndex: 108, curIndex: 0, nextIndex: 1 });
    expect(getNeighborIndices(108, 109)).toEqual({ prevIndex: 107, curIndex: 108, nextIndex: 0 });
  });

  test("steps electron angles with bounded delta time and wraps within [0, 2pi)", () => {
    const atom = createAtomState(ELEMENTS[0]);
    expect(atom.protons).toBe(1);
    expect(atom.neutrons).toBe(0);
    expect(atom.electrons).toHaveLength(1);

    const initialEa = atom.electrons[0].ea;
    stepAtomElectrons(atom, 1 / 60);
    expect(atom.electrons[0].ea).not.toBe(initialEa);
    expect(atom.electrons[0].ea).toBeGreaterThanOrEqual(0);
    expect(atom.electrons[0].ea).toBeLessThan(TWO_PI);
  });
});
