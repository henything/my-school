-- Capacity limits are no longer part of group enrollment. Preserve task history.
UPDATE "tasks"
SET "status" = 'CLOSED',
    "closed_at" = CURRENT_TIMESTAMP,
    "closed_comment" = 'Лимит мест в группах отменён.'
WHERE "type" = 'GROUP_OVER_CAPACITY'
  AND "status" IN ('OPEN', 'IN_PROGRESS');
