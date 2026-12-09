import ExcelJS from 'exceljs';
import type { AnalyticsDashboard } from './analytics-service';
export async function createAnalyticsWorkbook(report: AnalyticsDashboard) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Азбука движения';
  const summary = workbook.addWorksheet('Сводка');
  summary.addRow(['Аналитика школы', report.month]);
  summary.addRow(['Данные на', report.asOf]);
  summary.addRow(['Обновлено МСК', new Date(report.generatedAt).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })]);
  for (const [field, label, options] of [
    ['branchId', 'Филиал', report.options.branches], ['groupId', 'Группа', report.options.groups], ['coachId', 'Тренер', report.options.coaches]
  ] as const) summary.addRow([label, report.filters[field] ? options.find(option => option.id === report.filters[field])?.name ?? 'Нет совпадения' : 'Все']);
  summary.addRow(['Удержала ЮKassa, ₽', report.receiptReconciliation.feeKopeks === null ? 'Нет данных' : report.receiptReconciliation.feeKopeks / 100]);
  summary.addRow(['После удержаний, ₽', report.receiptReconciliation.netKopeks === null ? 'Нет данных' : report.receiptReconciliation.netKopeks / 100]);
  summary.addRow(['Платежей без данных об удержаниях', report.receiptReconciliation.unknownFeeCount]);
  summary.addRow(['Показатель', 'Значение', 'Единица', 'Правило', 'Предыдущий месяц']);
  for (const metric of report.metrics) {
    const factor = metric.unit === 'money' ? 100 : 1;
    summary.addRow([metric.label, metric.value / factor, metric.unit === 'money' ? '₽' : metric.unit === 'percent' ? '%' : 'шт.', metric.note, (report.previous.find(value => value.key === metric.key)?.value ?? 0) / factor]);
  }
  for (const warning of report.warnings) summary.addRow(['Полнота данных', warning]);
  const history = workbook.addWorksheet('По месяцам');
  history.addRow(['Месяц', ...report.metrics.map(metric => `${metric.label}${metric.unit === 'money' ? ', ₽' : metric.unit === 'percent' ? ', %' : ''}`)]);
  for (const month of report.history) history.addRow([month.month, ...report.metrics.map(metric => (month.values[metric.key] ?? 0) / (metric.unit === 'money' ? 100 : 1))]);
  const groups = workbook.addWorksheet('Группы');
  groups.addRow(['Группа', 'Филиал', 'Тренер', 'Активные', 'Приход, ₽', 'Долг, ₽']);
  for (const group of report.groupRows) groups.addRow([group.name, group.branchName, group.coachName, group.activeChildrenCount, group.receiptAmountKopeks / 100, group.debtAmountKopeks / 100]);
  const coaches = workbook.addWorksheet('Зарплаты');
  coaches.addRow(['Тренер', 'Полностью оплаченные счета, ₽', 'Зарплата 25%, ₽']);
  for (const coach of report.coachRows) coaches.addRow([coach.coachName, coach.invoiceAmountKopeks / 100, coach.salaryAmountKopeks / 100]);
  const attendance = workbook.addWorksheet('Причины пропусков');
  attendance.addRow(['Отметка', 'Количество']);
  const labels = { present: 'Присутствовали', sickness: 'Болезнь', vacation: 'Отпуск', unexcused: 'Без уважительной причины', other: 'Другие пропуски' };
  for (const [key, count] of Object.entries(report.reasons)) attendance.addRow([labels[key as keyof typeof labels], count]);
  for (const metric of report.metrics) {
    const sheet = workbook.addWorksheet(metric.label.slice(0, 31));
    sheet.addRow(['Ученик', 'Группа', 'Филиал', 'Тренер', 'Дата', 'Счёт', 'Сумма, ₽', 'Пояснение']);
    for (const row of metric.rows) sheet.addRow([row.child, row.group, row.branch, row.coach, row.date, row.document, row.amountKopeks === null ? null : row.amountKopeks / 100, row.note]);
  }
  workbook.eachSheet(sheet => {
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.getRow(1).font = { bold: true };
    sheet.columns.forEach(column => { column.width = 25; });
    sheet.eachRow(row => row.eachCell(cell => { cell.alignment = { vertical: 'top', wrapText: true }; }));
  });
  return workbook.xlsx.writeBuffer();
}
