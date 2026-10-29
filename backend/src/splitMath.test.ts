import { describe, it, expect } from 'vitest';
import { calculatePayoutSplit } from './splitMath';

describe('Financial Split Math & Penny-Remainder Invariants', () => {
  it('correctly calculates standard ₹1,000.00 payout at 2% TDS (Sec 194C)', () => {
    const gross = 100000n; // ₹1,000.00
    const res = calculatePayoutSplit(gross, 2);

    expect(res.grossAmountPaise).toBe(100000n);
    expect(res.tdsPaise).toBe(2000n); // ₹20.00
    expect(res.feePaise).toBe(1000n); // ₹10.00 (1%)
    expect(res.vendorNetPaise).toBe(97000n); // ₹970.00
    expect((-res.grossAmountPaise) + res.vendorNetPaise + res.tdsPaise + res.feePaise).toBe(0n);
  });

  it('correctly calculates standard ₹1,000.00 payout at 10% TDS (Sec 194J)', () => {
    const gross = 100000n; // ₹1,000.00
    const res = calculatePayoutSplit(gross, 10);

    expect(res.grossAmountPaise).toBe(100000n);
    expect(res.tdsPaise).toBe(10000n); // ₹100.00
    expect(res.feePaise).toBe(1000n); // ₹10.00 (1%)
    expect(res.vendorNetPaise).toBe(89000n); // ₹890.00
    expect((-res.grossAmountPaise) + res.vendorNetPaise + res.tdsPaise + res.feePaise).toBe(0n);
  });

  it('guarantees zero-loss penny-remainder allocation on odd prime amount ₹100.03 (10003 paise) at 2% TDS', () => {
    const gross = 10003n; // ₹100.03
    const res = calculatePayoutSplit(gross, 2);

    // 10003 * 2 / 100 = 200 paise (₹2.00)
    expect(res.tdsPaise).toBe(200n);
    // 10003 * 1 / 100 = 100 paise (₹1.00)
    expect(res.feePaise).toBe(100n);
    // 10003 - 200 - 100 = 9703 paise (₹97.03)
    expect(res.vendorNetPaise).toBe(9703n);

    // Exact Zero-Sum Conservation Invariant
    const sum = (-res.grossAmountPaise) + res.vendorNetPaise + res.tdsPaise + res.feePaise;
    expect(sum).toBe(0n);
  });

  it('guarantees zero-loss penny-remainder allocation on odd prime amount ₹100.03 (10003 paise) at 10% TDS', () => {
    const gross = 10003n; // ₹100.03
    const res = calculatePayoutSplit(gross, 10);

    // 10003 * 10 / 100 = 1000 paise (₹10.00)
    expect(res.tdsPaise).toBe(1000n);
    // 10003 * 1 / 100 = 100 paise (₹1.00)
    expect(res.feePaise).toBe(100n);
    // 10003 - 1000 - 100 = 8903 paise (₹89.03)
    expect(res.vendorNetPaise).toBe(8903n);

    const sum = (-res.grossAmountPaise) + res.vendorNetPaise + res.tdsPaise + res.feePaise;
    expect(sum).toBe(0n);
  });

  it('handles micro-amount odd prime ₹13.37 (1337 paise) without losing 1 paisa', () => {
    const gross = 1337n;
    const res = calculatePayoutSplit(gross, 2);

    // 1337 * 2 / 100 = 26 paise
    expect(res.tdsPaise).toBe(26n);
    // 1337 * 1 / 100 = 13 paise
    expect(res.feePaise).toBe(13n);
    // 1337 - 26 - 13 = 1298 paise
    expect(res.vendorNetPaise).toBe(1298n);

    expect((-gross) + res.vendorNetPaise + res.tdsPaise + res.feePaise).toBe(0n);
  });

  it('rejects zero or negative gross amounts with explicit error', () => {
    expect(() => calculatePayoutSplit(0n, 2)).toThrow('Gross amount must be strictly greater than 0 paise');
    expect(() => calculatePayoutSplit(-500n, 2)).toThrow('Gross amount must be strictly greater than 0 paise');
  });

  it('rejects unsupported TDS rate percentages', () => {
    // @ts-expect-error test invalid runtime inputs
    expect(() => calculatePayoutSplit(10000n, 5)).toThrow('Invalid TDS rate');
  });
});
