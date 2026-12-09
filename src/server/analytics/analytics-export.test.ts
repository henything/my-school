import ExcelJS from 'exceljs';
import { expect, it } from 'vitest';
import { createAnalyticsWorkbook } from './analytics-export';
import { calculateAnalytics, type AnalyticsSource } from './analytics-calculations';
it('exports all metrics and numeric rubles, preserving literal spreadsheet text', async () => {
  const source: AnalyticsSource = { children: [], groups: [], subscriptions: [], invoices: [], payments: [], attendance: [], audits: [], trials: [], tasks: [] };
  const filters = { month: '2026-12', branchId: '', groupId: '', coachId: '' };
  const result = calculateAnalytics(source, filters, new Date('2026-12-20T12:00:00Z'));
  result.metrics[0].value = 123456;
  result.metrics[0].rows.push({ id: 'p', groupId: null, child: '=1+1', group: 'Группа', branch: 'Филиал', coach: 'Тренер', date: '2026-12-10', document: 'СЧ-1', amountKopeks: 123456, note: 'Оплата' });
  const buffer = await createAnalyticsWorkbook({ ...result, receiptReconciliation: { grossKopeks: 123456, feeKopeks: 0, netKopeks: 123456, unknownFeeCount: 0 }, filters, generatedAt: '2026-12-20T12:00:00Z', previous: [], history: [], options: { groups: [], branches: [], coaches: [] } });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  expect(workbook.getWorksheet('Приход')!.getCell('A2').value).toBe('=1+1');
  expect(workbook.getWorksheet('Приход')!.getCell('G2').value).toBe(1234.56);
  expect(workbook.worksheets).toHaveLength(result.metrics.length + 5);
});
