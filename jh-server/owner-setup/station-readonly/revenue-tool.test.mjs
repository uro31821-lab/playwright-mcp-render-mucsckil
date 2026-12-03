import test from 'node:test';
import assert from 'node:assert/strict';
import {forecast} from './revenue-tool.mjs';

const sample = {cumulativeRevenue:12000000, actualWorkdays:4, totalWorkdays:20};
test('returns the JH revenue assistant estimate and handles unavailable comparison', () => {
  const result = forecast(sample);
  assert.equal(result.dailyAverage, 3000000);
  assert.equal(result.estimatedMonthRevenue, 60000000);
  assert.equal(result.estimatedYearOverYearPercent, null);
  assert.equal(forecast({...sample,previousYearRevenue:0}).estimatedYearOverYearPercent, null);
  assert.equal(forecast({...sample,previousYearRevenue:50000000}).estimatedYearOverYearPercent, 20);
  assert.equal(forecast({...sample,cumulativeRevenue:0,previousYearRevenue:10}).estimatedYearOverYearPercent, -100);
  assert.equal(forecast({cumulativeRevenue:10,actualWorkdays:3,totalWorkdays:4}).estimatedMonthRevenue, 13);
});
test('accepts only the declared aggregate amounts and valid days', () => {
  for (const input of [null, {...sample,actualWorkdays:0},{...sample,totalWorkdays:3},
    {...sample,actualWorkdays:1.5},{...sample,totalWorkdays:32},{...sample,previousYearRevenue:-1},
    {...sample,cumulativeRevenue:NaN},{...sample,patient:'example'}]) assert.throws(() => forecast(input), RangeError);
});
