import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getGrowthStatus } from './ProfitLossGrowthBarChart';
import { formatINR } from '../../utils/formatters';
import { placeChartTooltip } from '../common/ChartTooltip';

test('tooltip placement flips at both edges and clamps when neither side fits', () => {
  assert.equal(placeChartTooltip(12, 200, 8, 312), 20);
  assert.equal(placeChartTooltip(307, 200, 8, 312), 99);
  assert.equal(placeChartTooltip(150, 280, 8, 312), 8);
  assert.equal(placeChartTooltip(43, 160, 28, 188), 28);
});

test('growth status distinguishes zero, neutral, profit, and loss without changing amounts', () => {
  assert.equal(getGrowthStatus({ invested: 0, valuation: 0 }), 'No invested value');
  assert.equal(getGrowthStatus({ invested: 4000, valuation: 4000 }), 'Break-even');
  assert.equal(getGrowthStatus({ invested: 4000, valuation: 5000 }), 'Profit');
  assert.equal(getGrowthStatus({ invested: 4000, valuation: 3000 }), 'Loss');
});

test('full tooltip amounts use Indian grouping and keep negative signs', () => {
  assert.equal(formatINR(4000), '₹4,000.00');
  assert.equal(formatINR(150000), '₹1,50,000.00');
  assert.equal(formatINR(-150000), '-₹1,50,000.00');
});
