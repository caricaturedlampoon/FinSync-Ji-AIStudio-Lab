import type { InvestmentHolding, Transaction } from '../types';

export function isInvestmentPosting(
  transaction: Transaction,
  transactions: readonly Transaction[],
  holdings: readonly InvestmentHolding[] = [],
): boolean {
  const isLinked = (row: Transaction) => Boolean(
    row.investmentId || row.investmentTransactionId || row.isInvestmentProfit || row.isInvestmentLoss ||
    holdings.some(holding => holding.transactions?.some(trade =>
      trade.linkedTransactionId === row.id || trade.linkedFeeTransactionId === row.id)),
  );
  return isLinked(transaction) || transactions.some(row =>
    (row.id === transaction.parentTransactionId || row.parentTransactionId === transaction.id) && isLinked(row));
}
