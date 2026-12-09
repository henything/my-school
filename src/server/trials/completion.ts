export function isTrialEnrollmentComplete(signingStatus: string | null | undefined, invoice?: {
  status: string;
  amountKopeks: number;
  paidAmountKopeks: number;
}) {
  return signingStatus === "SIGNED" && invoice?.status === "PAID" && invoice.paidAmountKopeks >= invoice.amountKopeks;
}
