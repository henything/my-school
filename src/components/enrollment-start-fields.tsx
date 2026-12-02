"use client";

import { useId, useState } from "react";
import { formatDate } from "@/lib/date-format";
import { datesForEnrollmentSchedule, enrollmentWeekday, type EnrollmentStartSelection } from "@/lib/enrollment-start-date";
import { Button } from "@/components/ui/button";

const weekdays = ["", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота", "воскресенье"];

export function EnrollmentStartFields({ trialDate, dates, busy, confirmLabel, onConfirm }: {
  trialDate: string;
  dates: string[];
  busy: boolean;
  confirmLabel: string;
  onConfirm: (selection: EnrollmentStartSelection) => void;
}) {
  const hintId = useId();
  const [weekday, setWeekday] = useState(0);
  const [useDate, setUseDate] = useState(false);
  const [requestedDate, setRequestedDate] = useState("");
  const availableDays = [...new Set(dates.map(enrollmentWeekday))].sort();
  const scheduled = datesForEnrollmentSchedule(dates, weekday);
  const lastDate = scheduled.at(-1);
  const firstDate = useDate
    ? requestedDate >= trialDate ? scheduled.find(date => date >= requestedDate) : undefined
    : scheduled[0];

  let hint: string;
  if (firstDate) hint = `Первое платное занятие · ${formatDate(firstDate)}`;
  else if (!lastDate) hint = "После пробного в расписании пока нет занятий по этому графику.";
  else if (!requestedDate) hint = "Выберите дату начала.";
  else if (requestedDate < trialDate) hint = `Выберите дату не раньше пробного занятия ${formatDate(trialDate)}.`;
  else hint = `По этому графику занятия пока запланированы до ${formatDate(lastDate)}. Для более позднего старта нужны занятия в расписании.`;

  return <>
    <label className="label">График<select className="field" value={weekday} onChange={event => setWeekday(Number(event.target.value))}>
      <option value={0}>Все занятия группы</option>
      {availableDays.map(day => <option key={day} value={day}>Раз в неделю · {weekdays[day]}</option>)}
    </select></label>
    <label className="label">Начало платных занятий<select className="field" value={useDate ? "DATE" : "NEXT"} onChange={event => {
      const byDate = event.target.value === "DATE";
      if (byDate && !requestedDate) setRequestedDate(scheduled[0] ?? trialDate);
      setUseDate(byDate);
    }}>
      <option value="NEXT">Со следующего занятия</option>
      <option value="DATE">С выбранной даты</option>
    </select></label>
    {useDate ? <label className="label">Дата начала<input className="field" type="date" min={trialDate} max={lastDate}
      value={requestedDate} aria-describedby={hintId} aria-invalid={!firstDate} onChange={event => setRequestedDate(event.target.value)} />
    </label> : null}
    <p className="text-sm" id={hintId} aria-live="polite">{hint}</p>
    <div><Button type="button" disabled={busy || !firstDate} onClick={() => {
      if (firstDate) onConfirm({ weekday, startDate: useDate ? requestedDate : null, expectedFirstDate: firstDate });
    }}>{confirmLabel}</Button></div>
  </>;
}
