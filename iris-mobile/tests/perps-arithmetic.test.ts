// LE-1 regressions: scenario() must form the exact rational target and PnL and
// round once, half away from zero, at 8 decimals; the estimate comparison must
// be exact. All inputs are SYNTHETIC and must pass parsePerps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoPerps, parsePerps, scenario } from '../src/core/perps';
const NOW = Date.parse('2026-12-01T23:00:00Z');

type Side = 'long' | 'short';
const report = (mark: string, size: string, side: Side, liq: string | null) => {
  const r = demoPerps(NOW);
  r.mark.priceUsd = mark; r.positions[0].sizeSol = size; r.positions[0].side = side; r.positions[0].liquidationPriceUsd = liq;
  const parsed = parsePerps(JSON.parse(JSON.stringify(r)), NOW);
  assert.ok(parsed, `synthetic input must pass parsePerps: ${mark} ${size} ${side} ${liq}`);
  return parsed!;
};

// Expected values computed independently with Python fractions.Fraction and
// decimal ROUND_HALF_UP (half away from zero) at 8 dp; see the arithmetic-fix
// oracle in the build scratch directory. Not derived from this module.
const T1 = '1.000000000000000000000000000001';
const TINY = '0.000000000000002469135790000001';
const BIG = '999999999999999.999999999999999999999999999999';
const NEAR_TIE = '100.000100005100005100005100005100';
const VECTORS: [string, string, string, Side, string | null, number, string, string, boolean | null][] = [
  // label, mark, sizeSol, side, liq, pct, priceUsd, pnlChangeUsd, crossesEstimate
  ['review 1: long +50, exact target 1.5…0015 above liq on floor grid', T1, '1', 'long', '1.500000000000000000000000000001', 50, '1.5', '0.5', false],
  ['review 2: short -50, exact target 0.5…0005 below liq on ceil grid', T1, '1', 'short', '0.500000000000000000000000000001', -50, '0.5', '0.5', false],
  ['review 3: tiny mark x large size PnL rounds up from the 8 dp tie', TINY, BIG, 'long', null, 50, '0', '1.2345679', null],
  ['review 4: negative shock, exact target just below the 8 dp tie', NEAR_TIE, '1', 'long', null, -0.0001, '100', '-0.0001', null],
  ['long +50, liq on ceil grid is crossed', T1, '1', 'long', '1.500000000000000000000000000002', 50, '1.5', '0.5', true],
  ['short -50, liq on floor grid is crossed', T1, '1', 'short', '0.5', -50, '0.5', '0.5', true],
  ['mirror long -50, liq on ceil grid is crossed', T1, '1', 'long', '0.500000000000000000000000000001', -50, '0.5', '-0.5', true],
  ['mirror long -50, liq on floor grid is not crossed', T1, '1', 'long', '0.5', -50, '0.5', '-0.5', false],
  ['mirror short +50, liq on floor grid is crossed', T1, '1', 'short', '1.500000000000000000000000000001', 50, '1.5', '-0.5', true],
  ['mirror short +50, liq on ceil grid is not crossed', T1, '1', 'short', '1.500000000000000000000000000002', 50, '1.5', '-0.5', false],
  ['long +5 exact touch', '150.5', '1', 'long', '158.025', 5, '158.025', '7.525', true],
  ['long +5, liq 1e-30 below target', '150.5', '1', 'long', '158.024999999999999999999999999999', 5, '158.025', '7.525', false],
  ['short -5 exact touch', '150.5', '1', 'short', '142.975', -5, '142.975', '7.525', true],
  ['short -5, liq 1e-30 above target', '150.5', '1', 'short', '142.975000000000000000000000000001', -5, '142.975', '7.525', false],
  ['short +5 exact touch', '150.5', '1', 'short', '158.025', 5, '158.025', '-7.525', true],
  ['long -5 exact touch', '150.5', '1', 'long', '142.975', -5, '142.975', '-7.525', true],
  ['review 3 mirror: short +50', TINY, BIG, 'short', null, 50, '0', '-1.2345679', null],
  ['review 3 mirror: long -50', TINY, BIG, 'long', null, -50, '0', '-1.2345679', null],
  ['review 3 mirror: short -50', TINY, BIG, 'short', null, -50, '0', '1.2345679', null],
  ['review 4 mirror: exact target just above the tie', '100.000100005100005100005100005101', '1', 'long', null, -0.0001, '100.00000001', '-0.0001', null],
  ['true exact price tie (negative shock) rounds away from zero', '100.005', '1', 'long', null, -0.0001, '100.0049', '-0.00010001', null],
  ['true exact tie, short PnL rounds away from zero', '100.005', '1', 'short', null, -0.0001, '100.0049', '0.00010001', null],
  ['true exact tie (positive shock) rounds away from zero', '100.005', '1', 'long', null, 0.0001, '100.00510001', '0.00010001', null],
  ['ordinary demo input keeps its display', '150', '10', 'long', '123', -5, '142.5', '-75', false],
  ['sub-resolution negative PnL displays 0, never -0', '150', '0.000000000000000000000000000001', 'long', null, -5, '142.5', '0', null],
  ['sub-resolution positive PnL displays 0', '150', '0.000000000000000000000000000001', 'short', null, -5, '142.5', '0', null],
];
for (const [label, mark, size, side, liq, pct, priceUsd, pnlChangeUsd, crossesEstimate] of VECTORS) {
  test(`LE-1 vector: ${label}`, () => {
    assert.deepEqual(scenario(report(mark, size, side, liq), pct, NOW), { priceUsd, pnlChangeUsd, crossesEstimate });
  });
}

// Deterministic, bounded rational property check. The oracle below works on
// exact fractions with each input's own denominator (no 1e30 padding) and is
// written independently of src/core/perps.ts.
type Q = { n: bigint; d: bigint };
const q = (s: string): Q => { const [i, f = ''] = s.split('.'); return { n: BigInt(i + f), d: 10n ** BigInt(f.length) }; };
const round8 = ({ n, d }: Q): string => {
  const neg = n < 0n, a = neg ? -n : n;
  const r = (2n * a * 100_000_000n + d) / (2n * d); // floor(a*1e8/d + 1/2): ties go away from zero
  const whole = (r / 100_000_000n).toString(), frac = (r % 100_000_000n).toString().padStart(8, '0').replace(/0+$/, '');
  return `${neg && r !== 0n ? '-' : ''}${whole}${frac ? '.' + frac : ''}`;
};
const oracle = (mark: string, size: string, side: Side, liq: string | null, k: bigint) => {
  const m = q(mark), u = q(size);
  const target: Q = { n: m.n * (1_000_000n + k), d: m.d * 1_000_000n };
  const pnl: Q = { n: u.n * m.n * k * (side === 'long' ? 1n : -1n), d: u.d * m.d * 1_000_000n };
  let crosses: boolean | null = null;
  if (liq !== null) { const l = q(liq), lhs = target.n * l.d, rhs = l.n * target.d; crosses = side === 'long' ? lhs <= rhs : lhs >= rhs; }
  return { priceUsd: round8(target), pnlChangeUsd: round8(pnl), crossesEstimate: crosses };
};
// A decimal on the 1e-30 grid, as the shortest text the venue grammar accepts.
const grid30 = (v: bigint): string => {
  const P = 10n ** 30n, f = (v % P).toString().padStart(30, '0').replace(/0+$/, '');
  return `${v / P}${f ? '.' + f : ''}`;
};
const fitsGrammar = (v: bigint) => v > 0n && v < 10n ** 45n; // positive, at most 15 integer digits
let seed = 0x1e1n;
const rnd = (below: bigint) => { seed = (seed * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n); return (seed >> 11n) % below; };
const randomDecimal = () => {
  const intDigits = Number(rnd(16n)), fracDigits = Number(rnd(31n));
  const v = rnd(10n ** BigInt(intDigits)) * 10n ** 30n + rnd(10n ** BigInt(fracDigits)) * 10n ** BigInt(30 - fracDigits);
  return v > 0n ? v : 1n;
};
const randomK = () => rnd(1_000_001n) - 500_000n; // pct in [-50, 50] with 4 decimals

test('the test-side rational oracle reproduces every Python-derived vector', () => {
  for (const [label, mark, size, side, liq, pct, priceUsd, pnlChangeUsd, crossesEstimate] of VECTORS)
    assert.deepEqual(oracle(mark, size, side, liq, BigInt(Math.round(pct * 10000))), { priceUsd, pnlChangeUsd, crossesEstimate }, label);
});

test('rational property: liq at the target grid neighbours, both sides and both shock signs', () => {
  let checked = 0, crossedTrue = 0, crossedFalse = 0;
  for (let i = 0; i < 400; i++) {
    const M = randomDecimal(), U = randomDecimal(), k = randomK(), side: Side = rnd(2n) ? 'long' : 'short';
    const floor = M * (1_000_000n + k) / 1_000_000n; // floor of the exact target on the 1e-30 grid
    for (const L of [floor - 1n, floor, floor + 1n, floor + 2n]) {
      if (!fitsGrammar(L)) continue;
      const [mark, size, liq] = [grid30(M), grid30(U), grid30(L)];
      const want = oracle(mark, size, side, liq, k);
      assert.deepEqual(scenario(report(mark, size, side, liq), Number(k) / 10000, NOW), want, JSON.stringify({ mark, size, side, liq, k: String(k) }));
      checked++; if (want.crossesEstimate) crossedTrue++; else crossedFalse++;
    }
  }
  assert.ok(checked >= 1000 && crossedTrue > 100 && crossedFalse > 100, `coverage ${checked}/${crossedTrue}/${crossedFalse}`);
});

test('rational property: marks and sizes constructed beside an 8 dp tie of price and PnL', () => {
  let checked = 0;
  for (let i = 0; i < 300; i++) {
    let k = randomK(); if (k === 0n) k = 1n;
    const side: Side = rnd(2n) ? 'long' : 'short';
    // Price ties: a mark whose exact target sits next to (2j+1)*5e-9.
    const tie36 = (2n * rnd(10n ** 12n) + 1n) * 5n * 10n ** 27n; // the tie in 1e-36 units
    const base = tie36 / (1_000_000n + k);
    for (const M of [base - 1n, base, base + 1n]) {
      if (!fitsGrammar(M)) continue;
      const mark = grid30(M), want = oracle(mark, '1', side, null, k);
      assert.deepEqual(scenario(report(mark, '1', side, null), Number(k) / 10000, NOW), want, JSON.stringify({ mark, side, k: String(k) }));
      checked++;
    }
    // PnL ties: a size whose exact PnL sits next to (2j+1)*5e-9 for a random mark.
    const M = randomDecimal(), pnlTie66 = (2n * rnd(10n ** 10n) + 1n) * 5n * 10n ** 57n; // the tie in 1e-66 units
    const absK = k < 0n ? -k : k, ubase = pnlTie66 / (M * absK);
    for (const U of [ubase - 1n, ubase, ubase + 1n]) {
      if (!fitsGrammar(U)) continue;
      const [mark, size] = [grid30(M), grid30(U)], want = oracle(mark, size, side, null, k);
      assert.deepEqual(scenario(report(mark, size, side, null), Number(k) / 10000, NOW), want, JSON.stringify({ mark, size, side, k: String(k) }));
      checked++;
    }
  }
  assert.ok(checked >= 500, `coverage ${checked}`);
});
