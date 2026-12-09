import { TrialCards } from "./components/trial-cards";
import { CreateTrialForm, ConvertTrialForm, TransferTrialForm, TrialAttendanceButtons } from "@/app/admin/trials/components/trial-admin-forms";
import { StatusBadge } from "@/components/badges";
import { formatLessonDateTime } from "@/lib/date-format";
import { requireRole } from "@/server/auth/current-user";
import { listGroups } from "@/server/groups/group-service";
import { listChildren } from "@/server/children/child-service";
import { listParents } from "@/server/parents/parent-service";
import { ADMIN_ROLES } from "@/server/rbac/rbac";
import { listLessons } from "@/server/schedule/lesson-service";
import { listTrials } from "@/server/trials/trial-service";
import { TrialTaskActions } from "@/app/coach/trial-followup-list";
import { TrialEnrollmentLink } from "@/components/trial-enrollment-link";
import { TrialSigningControls } from "@/components/trial-signing-controls";

export default async function TrialsPage() {
  const currentUser = await requireRole(ADMIN_ROLES);
  const [trials, lessons, groups, children, parents] = await Promise.all([listTrials(currentUser), listLessons(currentUser), listGroups(currentUser), listChildren(currentUser), listParents(currentUser)]);
  const activeGroups = groups.filter((group) => group.status !== "ARCHIVED");
  const pendingCount = trials.filter((trial) => !trial.completed && (trial.status === "TRIAL_ATTENDED" || trial.status === "TRIAL_NO_SHOW")).length;

  return (
    <div className="grid gap-6">
      <section>
        <div className="mt-2 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold">Пробные занятия</h1>
          </div>
          <span className="badge bg-[var(--yellow-soft)] text-[var(--warning-strong)]">К обработке: {pendingCount}</span>
        </div>
      </section>

      <details>
        <summary className="w-fit cursor-pointer rounded-lg border border-[var(--line)] bg-white px-4 py-3 font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]">Добавить пробника</summary>
        <div className="mt-3"><CreateTrialForm lessons={lessons} /></div>
      </details>

      <TrialCards items={trials.map((trial) => {
              const isClosed = trial.status === "TRANSFERRED_TO_ADMIN" || trial.status === "CONVERTED_TO_ACTIVE";

              return { id: trial.id, childName: trial.childName, parentName: trial.parentName, phone: trial.parentPhone,
                group: trial.group.name, date: formatLessonDateTime(trial.lesson.lessonDate, trial.lesson.startTime, trial.lesson.endTime),
                status: trial.status, completed: trial.completed, detail: (
                <article className={trial.status === "TRIAL_ATTENDED" || trial.status === "TRIAL_NO_SHOW" ? "rounded-lg border border-[#ffe08a] bg-[var(--yellow-soft)] p-4" : "rounded-lg border border-[var(--line)] bg-white p-4"}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-lg font-bold">{trial.childName ?? "Пробник без имени"}</h3>
                      <div className="mt-1 flex flex-wrap gap-2 text-sm text-[var(--muted)]">
                        <span>
                          {formatLessonDateTime(trial.lesson.lessonDate, trial.lesson.startTime, trial.lesson.endTime)}
                        </span>
                        <span>{trial.group.name}</span>
                        <span>{trial.coach.displayName}</span>
                        {trial.parentName ? <span>Родитель: {trial.parentName}</span> : null}
                        {trial.parentPhone ? <span>{trial.parentPhone}</span> : null}
                        {trial.childAge != null ? <span>Возраст: {trial.childAge}</span> : null}
                        {trial.parentVkUrl ? <span>ВК: {trial.parentVkUrl}</span> : null}
                        {trial.convertedChild ? <span>Ребёнок: {trial.convertedChild.fullName}</span> : null}
                      </div>
                      {trial.comment ? <p className="mt-2 text-sm text-[var(--muted)]">{trial.comment}</p> : null}
                      {trial.journey?.mode === "PRODUCTION" ? <p className="mt-2 text-sm">Заявка на зачисление · {trial.journey.paidAt ? "оплачена" : trial.journey.invoiceId ? trial.signingPackage?.status === "SIGNED" ? "ожидает оплату" : "ожидает подпись" : "в работе"}</p> : null}
                      {trial.journey?.processingError ? <p className="mt-2 rounded-lg border border-red-300 bg-red-50 p-2 text-sm text-red-800">Требует проверки: {trial.journey.processingError}</p> : null}
                    </div>
                    <StatusBadge status={trial.status} />
                  </div>
                  {!isClosed && trial.status !== "WANTS_TO_CONTINUE" && trial.status !== "NOT_PLANNING" ? <TrialAttendanceButtons trialId={trial.id} status={trial.status} /> : null}
                  {trial.trialAttended === true && ["TRIAL_ATTENDED", "CONTACT_COLLECTED"].includes(trial.status) ? <TrialTaskActions trial={trial} /> : null}
                  {trial.status === "WANTS_TO_CONTINUE" && trial.journey && !trial.journey.invoiceId && trial.signingPackage
                    ? <p className="mt-2 text-sm text-[var(--warning-strong)]">Проверьте уже отправленные документы и согласованный старт перед выставлением первого счёта.</p> : null}
                  {(trial.status === "WANTS_TO_CONTINUE" && (!trial.convertedChild || (trial.enrollmentInvite?.claimed && !trial.journey?.invoiceId && !trial.signingPackage))
                    || (trial.journey?.billingConfirmed && trial.enrollmentInvite && trial.convertedChild?.status === "ACTIVE"))
                    ? <div className="mt-4"><TrialEnrollmentLink trialId={trial.id} canConfigure={trial.status === "WANTS_TO_CONTINUE"} preparedDate={trial.journey?.firstPaidDate} /></div> : null}
                  {process.env.FDOC_MVP_ENABLED === "true" && (!trial.enrollmentInvite || trial.enrollmentInvite.claimed)
                    ? <TrialSigningControls trialId={trial.id} attended={trial.trialAttended === true} signing={trial.signingPackage} canDownload
                      canManual={Boolean(trial.journey?.billingConfirmed || (trial.status === "WANTS_TO_CONTINUE" && trial.convertedChild?.status === "TRIAL"))} /> : null}
                  {!trial.journey && trial.status !== "WANTS_TO_CONTINUE" ? <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
                    <ConvertTrialForm trial={trial} groups={activeGroups} childRows={children} parents={parents} />
                    <TransferTrialForm trialId={trial.id} disabled={isClosed} />
                  </div> : null}
                </article>
              ) };
            })} />
    </div>
  );
}
