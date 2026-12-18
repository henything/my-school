import { describe, expect, it } from 'vitest';
import { calculateAnalytics, normalizeAnalyticsFilters, type AnalyticsSource } from './analytics-calculations';
const d = (date: string) => new Date(date.includes('T') ? date : `${date}T00:00:00Z`);
const now = d('2026-12-20T12:00:00Z');
function fixture(): AnalyticsSource {
  return {
    groups: [{ id: 'g', name: 'Группа', status: 'ACTIVE', branchId: 'b', mainCoachId: 'coach', capacityLimit: 10, createdAt: d('2026-01-01'), branch: { name: 'Филиал' }, mainCoach: { user: { displayName: 'Тренер' } } }],
    children: [{ id: 'c', fullName: 'Ученик', status: 'ACTIVE', currentGroupId: 'g', createdAt: d('2026-10-01'), groupMemberships: [{ groupId: 'g', startDate: d('2026-10-05'), endDate: null }] }],
    subscriptions: [{ id: 's', childId: 'c', periodStart: d('2026-11-01'), periodEnd: d('2026-11-30'), createdAt: d('2026-11-01') }],
    invoices: [{ id: 'i', number: 'СЧ-1', childId: 'c', parentId: 'p', subscriptionId: 's', status: 'PAID', amountKopeks: 400000, paidAmountKopeks: 400000, issuedAt: d('2026-11-01'), paidAt: d('2026-12-05'), cancelledAt: null, subscription: { periodStart: d('2026-11-01'), periodEnd: d('2026-11-30') } }],
    payments: [ { id: 'p1', invoiceId: 'i', childId: 'c', status: 'SUCCEEDED', amountKopeks: 200000, paidAt: d('2026-11-05') }, { id: 'p2', invoiceId: 'i', childId: 'c', status: 'SUCCEEDED', amountKopeks: 200000, paidAt: d('2026-12-05') } ],
    trials: [], attendance: [], tasks: [], audits: []
  };
}
function report(source: AnalyticsSource, month = '2026-12', extras = {}) { return calculateAnalytics(source, { month, branchId: '', coachId: '', groupId: '', ...extras }, now); }
const value = (result: ReturnType<typeof report>, key: string) => result.metrics.find(metric => metric.key === key)!.value;
describe('agreed analytics rules', () => {
  it('removes archive-annulled invoices from every month while preserving received cash', () => {
    const source = fixture();
    source.invoices[0].status = 'CANCELLED';
    source.invoices[0].cancelledAt = d('2026-12-18');
    source.invoices[0].paidAmountKopeks = 200000;
    source.invoices[0].paidAt = null;
    source.audits.push({ entityId: 'i', entityType: 'Invoice', action: 'INVOICE_CANCELLED_ON_CHILD_ARCHIVE', oldValue: { status: 'PARTIALLY_PAID' }, newValue: { status: 'CANCELLED' }, createdAt: d('2026-12-18') });
    for (const month of ['2026-11', '2026-12']) {
      const result = report(source, month);
      expect(value(result, 'receipt')).toBe(200000);
      for (const key of ['debt', 'debtors', 'waiting', 'overdue', 'salary', 'paid']) expect(value(result, key)).toBe(0);
      expect(result.coachRows).toEqual([]);
    }
  });

  it('counts cash when received and salary only in the month the whole invoice was paid', () => {
    const source = fixture();
    const november = report(source, '2026-11'), december = report(source);
    expect(value(november, 'receipt')).toBe(200000);
    expect(value(november, 'debt')).toBe(200000);
    expect(value(november, 'salary')).toBe(0);
    expect(value(december, 'receipt')).toBe(200000);
    expect(value(december, 'debt')).toBe(0);
    expect(value(december, 'salary')).toBe(100000);
    expect(december.coachRows[0].salaryAmountKopeks).toBe(100000);
  });
  it('preserves debt before a later cancellation and excludes cancelled invoices at the snapshot', () => {
    const source = fixture(); source.invoices[0].status = 'CANCELLED'; source.invoices[0].cancelledAt = d('2026-12-10');
    expect(value(report(source, '2026-11'), 'debt')).toBe(200000);
    expect(value(report(source), 'debt')).toBe(0);
    expect(value(report(source), 'salary')).toBe(0);
  });
  it('reconstructs invoice amount before a later recalculation', () => {
    const source = fixture(); source.invoices[0].amountKopeks = 600000; source.invoices[0].paidAt = null;
    source.audits.push({ entityId: 's', entityType: 'Subscription', action: 'SUBSCRIPTION_AND_INVOICE_RECALCULATED', createdAt: d('2026-12-10'), oldValue: { invoiceAmountKopeks: 400000 }, newValue: { invoiceId: 'i', invoiceAmountKopeks: 600000 } });
    expect(value(report(source, '2026-11'), 'debt')).toBe(200000);
    expect(value(report(source), 'debt')).toBe(200000);
  });
  it('restores active status before departure and does not count archiving a departed child twice', () => {
    const source = fixture(); source.children[0].status = 'ARCHIVED';
    source.audits.push({ entityId: 'c', entityType: 'Child', action: 'CHILD_STATUS_UPDATED', createdAt: d('2026-12-03'), oldValue: { status: 'ACTIVE' }, newValue: { status: 'LEFT' } }, { entityId: 'c', entityType: 'Child', action: 'CHILD_STATUS_UPDATED', createdAt: d('2026-12-06'), oldValue: { status: 'LEFT' }, newValue: { status: 'ARCHIVED' } });
    expect(value(report(source, '2026-11'), 'active')).toBe(1);
    expect(value(report(source), 'active')).toBe(0);
    expect(value(report(source), 'left')).toBe(1);
  });
  it('counts new students by first paid lesson date, excluding future enrollment', () => {
    const source = fixture(); source.children[0].groupMemberships[0].startDate = d('2026-12-25');
    expect(value(report(source), 'new')).toBe(0);
    expect(value(report(source), 'active')).toBe(0);
    source.children[0].groupMemberships[0].startDate = d('2026-12-05');
    expect(value(report(source), 'new')).toBe(1);
  });
  it('uses Moscow midnight and excludes future payments', () => {
    const source = fixture(); source.payments[0].paidAt = d('2026-11-30T21:00:00Z'); source.payments[1].paidAt = d('2026-12-21');
    expect(value(report(source, '2026-11'), 'receipt')).toBe(0);
    expect(value(report(source), 'receipt')).toBe(200000);
  });
  it('applies every organizational filter to all monetary and pupil metrics', () => {
    const source = fixture();
    for (const filters of [{ branchId: 'other' }, { groupId: 'other' }, { coachId: 'other' }]) {
      const result = report(source, '2026-12', filters);
      expect(result.metrics.every(metric => metric.value === 0)).toBe(true);
      expect(result.groupRows).toEqual([]);
      expect(result.coachRows).toEqual([]);
    }
  });
  it('converts only once on first full paid invoice, independently of trial month', () => {
    const source = fixture(); source.trials = [{ id: 't', childName: 'Ученик', convertedChildId: 'c', groupId: 'g', status: 'CONVERTED_TO_ACTIVE', lesson: { lessonDate: d('2026-11-01'), status: 'ATTENDANCE_COMPLETED' } }];
    expect(value(report(source, '2026-11'), 'converted')).toBe(0);
    expect(value(report(source), 'converted')).toBe(1);
    expect(value(report(source, '2026-11'), 'conversion')).toBe(0);
    source.trials[0].lesson.lessonDate = d('2026-12-01');
    expect(value(report(source), 'conversion')).toBe(100);
    source.trials.push({ ...source.trials[0], id: 't2' });
    expect(value(report(source), 'converted')).toBe(1);
  });
  it('excludes unmarked and cancelled attendance, gives final reasons priority', () => {
    const source = fixture(); const lesson = { id: 'l', groupId: 'g', lessonDate: d('2026-12-01'), status: 'ATTENDANCE_COMPLETED' };
    source.attendance = [ { id: 'a1', childId: 'c', status: 'PRESENT', finalStatus: null, lesson }, { id: 'a2', childId: 'c', status: 'NOT_MARKED', finalStatus: null, lesson }, { id: 'a3', childId: 'c', status: 'PRESENT', finalStatus: 'ABSENT_VACATION_APPROVED', lesson }, { id: 'a4', childId: 'c', status: 'PRESENT', finalStatus: null, lesson: { ...lesson, status: 'CANCELLED' } } ];
    const result = report(source);
    expect(value(result, 'attendance')).toBe(50);
    expect(value(result, 'unmarked')).toBe(1);
    expect(result.reasons.vacation).toBe(1);
  });
  it('does not count no-shows as attended trials and deduplicates the conversion cohort by child', () => {
    const source = fixture();
    const trial = { id: 't1', childName: 'Ученик', convertedChildId: 'c', groupId: 'g', status: 'CONVERTED_TO_ACTIVE', lesson: { lessonDate: d('2026-12-01'), status: 'ATTENDANCE_COMPLETED' } };
    source.trials = [trial, { ...trial, id: 't2' }, { ...trial, id: 't3', convertedChildId: null, status: 'TRIAL_NO_SHOW' }];
    const result = report(source);
    expect(value(result, 'trials')).toBe(2);
    expect(value(result, 'converted')).toBe(1);
    expect(result.metrics.find(metric => metric.key === 'conversion')!.rows).toHaveLength(1);
  });
  it('reconstructs group capacity and excludes lessons that have not started yet today', () => {
    const source = fixture(); source.groups[0].capacityLimit = 20;
    source.audits.push({ entityId: 'g', entityType: 'Group', action: 'GROUP_UPDATED', createdAt: d('2026-12-05'), oldValue: { capacityLimit: 10 }, newValue: { capacityLimit: 20 } });
    expect(report(source, '2026-11').metrics.some(metric => metric.key === ('fill' as string))).toBe(false);
    source.attendance.push({ id: 'a', childId: 'c', status: 'PRESENT', finalStatus: null, lesson: { id: 'l', groupId: 'g', lessonDate: d('2026-12-20'), startTime: '23:00', status: 'SCHEDULED' } });
    expect(value(report(source), 'attendance')).toBe(0);
  });
  it('keeps current debt correct when an imported partial payment has no dated history', () => {
    const source = fixture(); source.payments = []; source.invoices[0].paidAt = null; source.invoices[0].status = 'PARTIALLY_PAID'; source.invoices[0].paidAmountKopeks = 200000;
    const result = report(source);
    expect(value(result, 'debt')).toBe(200000);
    expect(value(result, 'salary')).toBe(0);
    expect(result.warnings.some(warning => warning.includes('история платежей'))).toBe(true);
  });
  it('preserves actual provider net income and does not invent an unknown commission', () => {
    const source = fixture();
    source.payments[1].provider = 'YOOKASSA'; source.payments[1].providerPaymentId = 'provider-id';
    expect(report(source).receiptReconciliation.netKopeks).toBeNull();
    source.webhookEvents = [{providerPaymentId: 'provider-id', payload: {object: {income_amount: {value:'1980.00'}}}}];
    expect(report(source).receiptReconciliation).toEqual({grossKopeks:200000, netKopeks:198000,feeKopeks:2000,unknownFeeCount:0});
  });
  it('restores stored group attribution without double-counting payments in average', () => {
    const source = fixture();
    source.groups.push({...source.groups[0],id:'g2',name:'Другая группа'});
    source.payments[1].subscription = {groupId:'g',lessonSnapshots:[{groupId:'g'},{groupId:'g2'}]};
    const result = report(source);
    expect(value(result,'receipt')).toBe(200000);
    expect(value(result,'average')).toBe(200000);
    expect(result.groupRows.map(row => row.receiptAmountKopeks)).toEqual([100000,100000]);
    expect(value(report(source,'2026-12',{groupId:'g2'}),'receipt')).toBe(100000);
  });
  it('separates overdue debt from awaiting payment and excludes unsigned provisional bills', () => {
    const source = fixture(); source.invoices[0].paidAt=null; source.invoices[0].status='PARTIALLY_PAID';source.payments.pop();source.invoices[0].paidAmountKopeks=200000;source.invoices[0].dueDate=d('2026-12-10');
    expect(value(report(source),'overdue')).toBe(200000);
    source.invoices[0].paymentDeadlineAt=d('2026-12-25');
    expect(value(report(source),'waiting')).toBe(200000);
    source.invoices[0].awaitingTrialSignature=true;
    expect(value(report(source),'debt')).toBe(0);
  });
  it('uses explicit trial attendance and recognises quarantine attendance marks', () => {
    const source=fixture();
    source.trials=[{id:'t',childName:'Ученик',convertedChildId:'c',groupId:'g',status:'CONTACT_COLLECTED',trialAttended:true,lesson:{lessonDate:d('2026-12-01'),status:'ATTENDANCE_COMPLETED'}}];
    source.attendance=[{id:'a',childId:'c',status:'ABSENT_QUARANTINE',finalStatus:null,lesson:{id:'l',groupId:'g',lessonDate:d('2026-12-01'),status:'ATTENDANCE_COMPLETED'}}];
    expect(value(report(source),'trials')).toBe(1);
    expect(value(report(source),'converted')).toBe(1);
    expect(report(source).reasons.other).toBe(1);
    expect(value(report(source),'unmarked')).toBe(0);
  });
  it('recognises normal exit settlement status changes and keeps departed group attribution', () => {
    const source=fixture();source.children[0].status='LEFT';source.children[0].currentGroupId=null;source.children[0].groupMemberships[0].endDate=d('2026-12-05');
    source.audits.push({entityId:'c',entityType:'Child',action:'CHILD_EXIT_SETTLED',createdAt:d('2026-12-05'),oldValue:null,newValue:{status:'LEFT',lastDate:'2026-12-04'}});
    expect(value(report(source,'2026-11'),'active')).toBe(1);
    expect(value(report(source),'left')).toBe(1);
    expect(value(report(source,'2026-12',{groupId:'g'}),'left')).toBe(1);
  });
  it('restores invoice amounts preceding manual corrections', () => {
    const source=fixture();source.invoices[0].amountKopeks=600000;source.invoices[0].paidAt=null;
    source.audits.push({entityId:'op',entityType:'BillingCorrectionOperation',action:'BILLING_CORRECTION_APPLIED',createdAt:d('2026-12-10'),oldValue:{value:400000},newValue:{kind:'INVOICE_AMOUNT',invoiceId:'i',previousValue:400000,nextValue:600000}});
    expect(value(report(source,'2026-11'),'debt')).toBe(200000);
  });
  it('has zero-safe empty states and rejects malformed/future periods', () => {
    const source: AnalyticsSource = { groups: [], children: [], subscriptions: [], invoices: [], payments: [], attendance: [], trials: [], tasks: [], audits: [] };
    expect(report(source).metrics.every(metric => metric.value === 0)).toBe(true);
    expect(() => normalizeAnalyticsFilters({ month: '2026-13' }, now)).toThrow();
    expect(() => normalizeAnalyticsFilters({ month: '2027-01' }, now)).toThrow();
    expect(normalizeAnalyticsFilters({}, now).month).toBe('2026-12');
  });
});
