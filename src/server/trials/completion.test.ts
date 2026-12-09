import {describe,it,expect} from "vitest";
import {isTrialEnrollmentComplete} from "./completion";
describe("completed enrollment",()=>{
 const paid={status:"PAID",amountKopeks:262500,paidAmountKopeks:262500};
 it("requires signed documents and a fully paid invoice",()=>expect(isTrialEnrollmentComplete("SIGNED",paid)).toBe(true));
 it("keeps missing and unsigned documents in work",()=>{for(const status of [undefined,null,"SENT","PARTIALLY_SIGNED"])expect(isTrialEnrollmentComplete(status,paid)).toBe(false);});
 it("does not trust stale paid timestamps or partial and refunded invoices",()=>{for(const status of ["ISSUED","PARTIALLY_PAID","CANCELLED"])expect(isTrialEnrollmentComplete("SIGNED",{...paid,status})).toBe(false);expect(isTrialEnrollmentComplete("SIGNED",{...paid,paidAmountKopeks:1})).toBe(false);expect(isTrialEnrollmentComplete("SIGNED")).toBe(false);});
});
