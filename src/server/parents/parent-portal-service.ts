import { getInvoiceState } from "@/lib/invoice-state";
import type { InvoiceStatus, PaymentRecordStatus } from "@/generated/prisma/enums";
import type { Prisma } from "@/generated/prisma/client";
import type { CurrentUser } from "@/server/auth/current-user";
import { getPrisma } from "@/server/db/prisma";
import { isLessonInChildPlan } from "@/server/children/attendance-plan";
import { serializeMedicalCertificate } from "@/server/medical-certificates/medical-certificate-service";
import { dateToKey } from "@/server/schedule/generation";
import { serializeVacationRequest } from "@/server/vacation-requests/vacation-request-service";
import { getActiveParentAccount } from "./parent-auth-service";

const childSummaryInclude = {
  attendancePlans: { select: { effectiveFrom: true, weekday: true } },
  currentGroup: {
    select: {
      id: true,
      name: true,
      address: true,
      branch: { select: { id: true, name: true, address: true } },
      mainCoach: { select: { id: true, user: { select: { displayName: true } } } }
    }
  },
  subscriptions: {
    orderBy: [{ periodEnd: "desc" as const }, { createdAt: "desc" as const }],
    take: 1,
    include: {
      _count: {
        select: {
          balanceTransactions: { where: { type: "MAKEUP_USED" as const, reason: "INVOICE_DISCOUNT" } }
        }
      },
      invoices: {
        where: { status: { not: "CANCELLED" as const } },
        orderBy: { issuedAt: "desc" as const },
        take: 1
      }
    }
  },
  invoices: {
    // Load every open invoice: old paid bills must not hide a newer debt.
    where: { status: { notIn: ["PAID", "CANCELLED"] as InvoiceStatus[] } },
    orderBy: [{ dueDate: "asc" as const }, { createdAt: "desc" as const }]
  }
};

type ParentChildSummary = Prisma.ChildGetPayload<{ include: typeof childSummaryInclude }>;

export async function getParentDashboard(currentUser: CurrentUser) {
  const account = await getActiveParentAccount(currentUser);
  const children = await getPrisma().child.findMany({
    where: {
      schoolId: currentUser.schoolId,
      parentId: account.parentId,
      status: { not: "ARCHIVED" }
    },
    include: childSummaryInclude,
    orderBy: { fullName: "asc" }
  });

  const childSummaries = [];
  for (const child of children) {
    childSummaries.push({
      ...serializeParentChild(child),
      upcomingLessons: child.currentGroup ? await listUpcomingLessonsForChild(currentUser.schoolId, child.currentGroup.id, child.attendancePlans, 2) : []
    });
  }

  return {
    parent: {
      id: account.parent.id,
      fullName: account.parent.fullName,
      phone: account.parent.phone,
      vkProfileUrl: account.parent.vkProfileUrl,
      benefitCategory: account.parent.benefitCategory,
      benefitStatus: account.parent.benefitStatus,
      benefitEvidenceId: account.parent.benefitEvidenceId,
      benefitFirstInvoiceMonth: account.parent.benefitFirstInvoiceMonth?.toISOString().slice(0, 10) ?? null,
      benefitReviewComment: account.parent.benefitReviewComment
    },
    children: childSummaries
  };
}

export async function getParentChildDetail(currentUser: CurrentUser, childId: string) {
  const account = await getActiveParentAccount(currentUser);
  const child = await getPrisma().child.findFirstOrThrow({
    where: {
      id: childId,
      schoolId: currentUser.schoolId,
      parentId: account.parentId,
      status: { not: "ARCHIVED" }
    },
    include: {
      ...childSummaryInclude,
      attendanceRecords: {
        include: {
          lesson: {
            select: {
              id: true,
              lessonDate: true,
              startTime: true,
              endTime: true,
              status: true,
              group: { select: { id: true, name: true } },
              branch: { select: { id: true, name: true } }
            }
          }
        },
        orderBy: { createdAt: "desc" },
        take: 20
      },
      makeupCredits: {
        orderBy: [{ status: "asc" }, { createdAt: "desc" }],
        take: 20
      },
      medicalCertificates: {
        include: {
          child: { select: { id: true, fullName: true, currentGroup: { select: { id: true, name: true } } } },
          attendanceRecord: {
            select: {
              id: true,
              status: true,
              finalStatus: true,
              lesson: { select: { id: true, lessonDate: true, startTime: true, endTime: true, group: { select: { id: true, name: true } } } }
            }
          },
          uploadedBy: { select: { id: true, displayName: true, role: true } },
          reviewedBy: { select: { id: true, displayName: true, role: true } }
        },
        orderBy: { createdAt: "desc" },
        take: 20
      },
      vacationRequests: {
        include: {
          child: { select: { id: true, fullName: true, currentGroup: { select: { id: true, name: true } } } },
          uploadedBy: { select: { id: true, displayName: true, role: true } },
          reviewedBy: { select: { id: true, displayName: true, role: true } }
        },
        orderBy: { createdAt: "desc" },
        take: 20
      }
    }
  });

  return {
    ...serializeParentChild(child),
    upcomingLessons: child.currentGroup ? await listUpcomingLessonsForChild(currentUser.schoolId, child.currentGroup.id, child.attendancePlans, 8) : [],
    attendance: child.attendanceRecords.map((record) => ({
      id: record.id,
      lessonId: record.lesson.id,
      lessonDate: dateToKey(record.lesson.lessonDate),
      startTime: record.lesson.startTime,
      endTime: record.lesson.endTime,
      lessonStatus: record.lesson.status,
      group: record.lesson.group,
      branch: record.lesson.branch,
      status: record.status,
      finalStatus: record.finalStatus
    })),
    makeups: child.makeupCredits.map((makeup) => ({
      id: makeup.id,
      reason: makeup.reason,
      status: makeup.status,
      assignedDate: makeup.assignedDate ? dateToKey(makeup.assignedDate) : null,
      usedAt: makeup.usedAt?.toISOString() ?? null
    })),
    pendingSickness: child.attendanceRecords
      .filter((record) => record.status === "ABSENT_SICK_PENDING" && !record.finalStatus)
      .map((record) => ({
        id: record.id,
        lessonDate: dateToKey(record.lesson.lessonDate),
        startTime: record.lesson.startTime,
        endTime: record.lesson.endTime,
        group: record.lesson.group
      })),
    medicalCertificates: child.medicalCertificates.map(serializeMedicalCertificate),
    vacationRequests: child.vacationRequests.map(serializeVacationRequest)
  };
}

export async function getParentDocumentCenter(currentUser: CurrentUser) {
  const account = await getActiveParentAccount(currentUser);
  const children = await getPrisma().child.findMany({
    where: {
      schoolId: currentUser.schoolId,
      parentId: account.parentId,
      status: { not: "ARCHIVED" }
    },
    include: {
      currentGroup: { select: { id: true, name: true } },
      attendanceRecords: {
        where: {
          status: "ABSENT_SICK_PENDING",
          finalStatus: null
        },
        include: {
          lesson: {
            select: {
              id: true,
              lessonDate: true,
              startTime: true,
              endTime: true,
              group: { select: { id: true, name: true } }
            }
          }
        },
        orderBy: [{ markedAt: "asc" }, { createdAt: "asc" }]
      },
      medicalCertificates: {
        include: {
          child: { select: { id: true, fullName: true, currentGroup: { select: { id: true, name: true } } } },
          attendanceRecord: {
            select: {
              id: true,
              status: true,
              finalStatus: true,
              lesson: { select: { id: true, lessonDate: true, startTime: true, endTime: true, group: { select: { id: true, name: true } } } }
            }
          },
          uploadedBy: { select: { id: true, displayName: true, role: true } },
          reviewedBy: { select: { id: true, displayName: true, role: true } }
        },
        orderBy: { createdAt: "desc" },
        take: 20
      },
      vacationRequests: {
        include: {
          child: { select: { id: true, fullName: true, currentGroup: { select: { id: true, name: true } } } },
          uploadedBy: { select: { id: true, displayName: true, role: true } },
          reviewedBy: { select: { id: true, displayName: true, role: true } }
        },
        orderBy: { createdAt: "desc" },
        take: 20
      }
    },
    orderBy: { fullName: "asc" }
  });

  return {
    children: children.map((child) => ({
      id: child.id,
      fullName: child.fullName,
      currentGroup: child.currentGroup,
      pendingSickness: child.attendanceRecords.map((record) => ({
        id: record.id,
        lessonDate: dateToKey(record.lesson.lessonDate),
        startTime: record.lesson.startTime,
        endTime: record.lesson.endTime,
        group: record.lesson.group
      })),
      medicalCertificates: child.medicalCertificates.map(serializeMedicalCertificate),
      vacationRequests: child.vacationRequests.map(serializeVacationRequest)
    }))
  };
}

export async function listParentInvoices(currentUser: CurrentUser) {
  const account = await getActiveParentAccount(currentUser);
  const invoices = await getPrisma().invoice.findMany({
    where: {
      schoolId: currentUser.schoolId,
      parentId: account.parentId
    },
    include: {
      child: { select: { id: true, fullName: true } },
      payments: { orderBy: { createdAt: "desc" } }
    },
    orderBy: [{ status: "asc" }, { dueDate: "desc" }, { createdAt: "desc" }]
  });

  return invoices.map(serializeInvoice);
}

async function listUpcomingLessonsForChild(
  schoolId: string,
  groupId: string,
  plans: Array<{ effectiveFrom: Date; weekday: number | null }>,
  limit: number
) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const lessons = await getPrisma().lesson.findMany({
    where: {
      schoolId,
      groupId,
      lessonDate: { gte: today },
      status: { not: "CANCELLED" }
    },
    select: {
      id: true,
      lessonDate: true,
      startTime: true,
      endTime: true,
      status: true,
      branch: { select: { id: true, name: true, address: true } },
      group: { select: { id: true, name: true, address: true } },
      coach: { select: { user: { select: { displayName: true } } } },
      substituteCoach: { select: { user: { select: { displayName: true } } } }
    },
    orderBy: [{ lessonDate: "asc" }, { startTime: "asc" }],
    take: 100
  });

  return lessons.filter((lesson) => isLessonInChildPlan(plans, lesson.lessonDate)).slice(0, limit).map((lesson) => ({
    id: lesson.id,
    lessonDate: dateToKey(lesson.lessonDate),
    startTime: lesson.startTime,
    endTime: lesson.endTime,
    status: lesson.status,
    branch: lesson.branch,
    group: { ...lesson.group, address: lesson.group.address ?? lesson.branch.address },
    coachName: lesson.substituteCoach?.user.displayName ?? lesson.coach.user.displayName
  }));
}

function serializeParentChild(child: ParentChildSummary) {
  const latestSubscription = child.subscriptions[0] ?? null;
  const openInvoices = child.invoices.filter((invoice) => !["PAID", "CANCELLED"].includes(invoice.status));

  return {
    id: child.id,
    fullName: child.fullName,
    birthDate: child.birthDate ? dateToKey(child.birthDate) : null,
    status: child.status,
    admissionStatus: child.admissionStatus,
    lessonBalance: child.cachedLessonBalance,
    makeupBalance: child.cachedMakeupBalance,
    currentGroup: child.currentGroup
      ? {
          id: child.currentGroup.id,
          name: child.currentGroup.name,
          address: child.currentGroup.address ?? child.currentGroup.branch.address,
          branch: child.currentGroup.branch,
          coachName: child.currentGroup.mainCoach.user.displayName
        }
      : null,
    latestSubscription: latestSubscription
      ? {
          id: latestSubscription.id,
          periodStart: dateToKey(latestSubscription.periodStart),
          periodEnd: dateToKey(latestSubscription.periodEnd),
          plannedLessonsCount: latestSubscription.plannedLessonsCount,
          baseLessonPriceKopeks: latestSubscription.baseLessonPriceKopeks ?? latestSubscription.lessonPriceKopeks,
          baseTotalAmountKopeks: latestSubscription.baseTotalAmountKopeks ?? latestSubscription.totalAmountKopeks,
          pricingSource: latestSubscription.pricingSource,
          totalAmountKopeks: latestSubscription.totalAmountKopeks,
          appliedMakeupCount: latestSubscription._count.balanceTransactions,
          paymentStatus: latestSubscription.paymentStatus,
          invoice: latestSubscription.invoices[0] ? serializeInvoiceSummary(latestSubscription.invoices[0]) : null
        }
      : null,
    openInvoices: openInvoices.map(serializeInvoiceSummary)
  };
}

function serializeInvoiceSummary(invoice: {
  id: string;
  number: string;
  status: InvoiceStatus;
  amountKopeks: number;
  manualAdjustmentKopeks?: number;
  amountBeforeDiscountKopeks?: number | null;
  discountAmountKopeks?: number;
  discountPercent?: number;
  discountCategory?: string | null;
  paidAmountKopeks: number;
  dueDate: Date;
  awaitingTrialSignature?: boolean;
  paymentDeadlineAt?: Date | null;
}) {
  return {
    id: invoice.id,
    number: invoice.number,
    ...getInvoiceState(invoice),
    amountKopeks: invoice.amountKopeks,
    manualAdjustmentKopeks: invoice.manualAdjustmentKopeks ?? 0,
    amountBeforeDiscountKopeks: invoice.amountBeforeDiscountKopeks ?? null,
    discountAmountKopeks: invoice.discountAmountKopeks ?? 0,
    discountPercent: invoice.discountPercent ?? 0,
    discountCategory: invoice.discountCategory ?? null,
    paidAmountKopeks: invoice.paidAmountKopeks,
    remainingAmountKopeks: invoice.amountKopeks - invoice.paidAmountKopeks,
    dueDate: dateToKey(invoice.dueDate),
    awaitingTrialSignature: invoice.awaitingTrialSignature ?? false,
    paymentDeadlineAt: invoice.paymentDeadlineAt?.toISOString() ?? null
  };
}

function serializeInvoice(invoice: {
  id: string;
  number: string;
  status: InvoiceStatus;
  amountKopeks: number;
  manualAdjustmentKopeks?: number;
  amountBeforeDiscountKopeks?: number | null;
  discountAmountKopeks?: number;
  discountPercent?: number;
  discountCategory?: string | null;
  paidAmountKopeks: number;
  dueDate: Date;
  periodStart: Date | null;
  periodEnd: Date | null;
  awaitingTrialSignature: boolean;
  paymentDeadlineAt: Date | null;
  issuedAt: Date;
  paidAt: Date | null;
  child: { id: string; fullName: string };
  payments: Array<{
    id: string;
    status: PaymentRecordStatus;
    provider: string;
    amountKopeks: number;
    paidAt: Date | null;
    failureReason: string | null;
    createdAt: Date;
  }>;
}) {
  return {
    ...serializeInvoiceSummary(invoice),
    periodStart: invoice.periodStart ? dateToKey(invoice.periodStart) : null,
    periodEnd: invoice.periodEnd ? dateToKey(invoice.periodEnd) : null,
    issuedAt: invoice.issuedAt.toISOString(),
    paidAt: invoice.paidAt?.toISOString() ?? null,
    child: invoice.child,
    payments: invoice.payments.map((payment) => ({
      id: payment.id,
      status: payment.status,
      provider: payment.provider,
      amountKopeks: payment.amountKopeks,
      paidAt: payment.paidAt?.toISOString() ?? null,
      failureReason: payment.failureReason,
      createdAt: payment.createdAt.toISOString()
    }))
  };
}
