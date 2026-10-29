export interface PayoutSplitResult {
  grossAmountPaise: bigint;
  tdsPaise: bigint;
  feePaise: bigint;
  vendorNetPaise: bigint;
  tdsRatePercent: 2 | 10;
}

export function calculatePayoutSplit(grossAmountPaise: bigint, tdsRatePercent: 2 | 10): PayoutSplitResult {
  if (grossAmountPaise <= 0n) {
    throw new Error('Gross amount must be strictly greater than 0 paise');
  }
  if (tdsRatePercent !== 2 && tdsRatePercent !== 10) {
    throw new Error('Invalid TDS rate: must be 2 (Sec 194C) or 10 (Sec 194J)');
  }

  const tdsPaise = (grossAmountPaise * BigInt(tdsRatePercent)) / 100n;
  const feePaise = (grossAmountPaise * 1n) / 100n;
  const vendorNetPaise = grossAmountPaise - tdsPaise - feePaise;

  if ((-grossAmountPaise) + vendorNetPaise + tdsPaise + feePaise !== 0n) {
    throw new Error('Ledger invariant violated: split did not balance to zero');
  }

  return {
    grossAmountPaise,
    tdsPaise,
    feePaise,
    vendorNetPaise,
    tdsRatePercent
  };
}
