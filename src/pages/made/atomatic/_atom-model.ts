import { ELEMENTS, type ElementData } from "./_elements";

export const TWO_PI = Math.PI * 2;
export const MAX_DT_SEC = 0.05;

export interface AtomElectron {
  w: number;
  h: number;
  oa: number;
  ea: number;
  or: number;
  er: number;
  op: number;
  ep: number;
}

export interface AtomState {
  tag: string;
  name: string;
  symbol: string;
  number: number;
  mass: number;
  shells: readonly number[];
  radius: number;
  protons: number;
  neutrons: number;
  electrons: AtomElectron[];
}

/**
 * Resolves a `?e=` element tag case-insensitively, falling back to Hydrogen (index 0)
 * when missing or unknown.
 */
export function resolveElementIndex(
  tag: string | null | undefined,
  elements: readonly ElementData[] = ELEMENTS,
): number {
  if (!tag) return 0;
  const normalized = tag.trim().toLowerCase();
  const idx = elements.findIndex((item) => item.tag === normalized);
  return idx === -1 ? 0 : idx;
}

/**
 * Computes wrapping previous, current, and next indices in the periodic table.
 */
export function getNeighborIndices(
  curIndex: number,
  count: number = ELEMENTS.length,
): { prevIndex: number; curIndex: number; nextIndex: number } {
  const safeCur = ((curIndex % count) + count) % count;
  const prevIndex = safeCur > 0 ? safeCur - 1 : count - 1;
  const nextIndex = safeCur + 1 < count ? safeCur + 1 : 0;
  return { prevIndex, curIndex: safeCur, nextIndex };
}

/**
 * Computes the standard isotope neutron count using Math.round(mass) - atomicNumber,
 * ensuring Hydrogen (mass 1.01, Z=1) has 0 neutrons rather than 1.
 */
export function computeNeutrons(atomicNumber: number, mass: number): number {
  return Math.max(0, Math.round(mass) - atomicNumber);
}

/**
 * Creates a mutable simulation state for an element.
 */
export function createAtomState(structure: ElementData, electronPhaseSign: 1 | -1 = 1): AtomState {
  const electrons: AtomElectron[] = [];
  const numShells = structure.shells.length;
  const orbitUnits = 0.49 / 265;

  for (let curShell = 1; curShell <= numShells; curShell++) {
    const ePerShell = structure.shells[curShell - 1];
    const orbitGap = (structure.radius / numShells) * orbitUnits;
    const period = 265 / ((structure.radius / numShells) * curShell);

    for (let e = 1; e <= ePerShell; e++) {
      electrons.push({
        w: orbitGap * curShell,
        h: orbitGap * (curShell * 0.8),
        oa: (Math.PI / ePerShell) * e,
        ea: (Math.PI / ePerShell) * e * electronPhaseSign,
        or: 1,
        er: -1,
        op: period,
        ep: period,
      });
    }
  }

  return {
    tag: structure.tag,
    name: structure.name,
    symbol: structure.symbol,
    number: structure.number,
    mass: structure.mass,
    shells: structure.shells,
    radius: structure.radius,
    protons: structure.number,
    neutrons: computeNeutrons(structure.number, structure.mass),
    electrons,
  };
}

function wrapAngle(angle: number): number {
  return ((angle % TWO_PI) + TWO_PI) % TWO_PI;
}

/**
 * Advances electron and orbit angles using clamped frame-rate-independent delta time.
 */
export function stepAtomElectrons(atom: AtomState, dtSec: number): void {
  const dt = Math.min(Math.max(dtSec, 0), MAX_DT_SEC);
  const frameScale = dt * 60;
  for (const e of atom.electrons) {
    e.ea = wrapAngle(e.ea + e.er * e.ep * 0.005 * frameScale);
    e.oa = wrapAngle(e.oa + e.or * e.op * 0.005 * frameScale);
  }
}

export function populateCard(card: Element | null, atom: ElementData): void {
  if (!card) return;
  const numberEl = card.querySelector(".number");
  const symbolEl = card.querySelector(".symbol");
  const nameEl = card.querySelector(".name");
  const massEl = card.querySelector(".mass");
  if (numberEl) numberEl.textContent = String(atom.number);
  if (symbolEl) symbolEl.textContent = atom.symbol;
  if (nameEl) nameEl.textContent = atom.name;
  if (massEl) massEl.textContent = String(atom.mass);

  const link = card.querySelector<HTMLAnchorElement>("a");
  if (link) {
    link.href = `?e=${encodeURIComponent(atom.tag)}`;
    link.dataset.tag = atom.tag;
  }
}

export function renderAtomCards(curIndex: number, elements: readonly ElementData[] = ELEMENTS): ElementData {
  const { prevIndex, nextIndex } = getNeighborIndices(curIndex, elements.length);
  const curAtom = elements[curIndex];
  const prevAtom = elements[prevIndex];
  const nextAtom = elements[nextIndex];

  const h2 = document.querySelector("h2");
  if (h2) h2.textContent = curAtom.name;
  document.title = `Atomatic ⚛️ ${curAtom.name}`;

  populateCard(document.querySelector("section.current"), curAtom);
  populateCard(document.querySelector("section.previous"), prevAtom);
  populateCard(document.querySelector("section.next"), nextAtom);

  return curAtom;
}

export function bindElementNavigation(onElementChange: (index: number) => void): void {
  const nav = document.querySelector("nav");
  nav?.addEventListener("click", (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    const link = (e.target as Element | null)?.closest<HTMLAnchorElement>("a[data-tag]");
    const tag = link?.dataset.tag;
    if (!tag) return;
    e.preventDefault();
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set("e", tag);
    window.history.pushState({}, "", nextUrl);
    onElementChange(resolveElementIndex(tag));
  });

  window.addEventListener("popstate", () => {
    const params = new URLSearchParams(window.location.search);
    onElementChange(resolveElementIndex(params.get("e")));
  });
}
