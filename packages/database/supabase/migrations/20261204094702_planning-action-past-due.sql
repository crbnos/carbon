-- Past Due: an open purchase order line or job that is overdue and still
-- required. MRP cannot move it from planning (an overdue order is frozen),
-- so the planner reviews it on the order. One value, in its own migration:
-- Postgres refuses a new enum value in the transaction that adds it.
ALTER TYPE "planningActionType" ADD VALUE IF NOT EXISTS 'Past Due';
