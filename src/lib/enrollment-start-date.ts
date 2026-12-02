export type EnrollmentStartSelection = {
  weekday: number;
  startDate: string | null;
  expectedFirstDate: string;
};

export function enrollmentWeekday(date: string) {
  return new Date(date).getUTCDay() || 7;
}

export function datesForEnrollmentSchedule(dates: string[], weekday: number) {
  return weekday === 0 ? dates : dates.filter(date => enrollmentWeekday(date) === weekday);
}
