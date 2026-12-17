-- On: an operator who scraps this part may take its replacement from the
-- shelf (line-side kanban stock). Off: the water spider brings it. The
-- scrapJobPart posting enforces it.
ALTER TABLE "item" ADD COLUMN IF NOT EXISTS "operatorPicksScrapReplacement" BOOLEAN NOT NULL DEFAULT FALSE;
