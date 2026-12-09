export type SubscriptionAllocationSource = { groupId: string | null; lessonSnapshots: Array<{ groupId: string }> } | null;

// Keep the stored lesson attribution: later moves must not move historical money.
export function allocateByLessonGroup(amountKopeks: number, subscription: SubscriptionAllocationSource) {
  const ids = subscription?.lessonSnapshots.map(snapshot => snapshot.groupId) ?? [];
  if (!ids.length) return [{ groupId: subscription?.groupId ?? null, amountKopeks }];
  const counts = new Map<string, number>();
  for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
  let allocated = 0;
  return Array.from(counts, ([groupId, count], index) => {
    const amount = index === counts.size - 1 ? amountKopeks - allocated : Math.round(amountKopeks * count / ids.length);
    allocated += amount;
    return { groupId, amountKopeks: amount };
  });
}
