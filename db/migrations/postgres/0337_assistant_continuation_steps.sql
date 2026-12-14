-- The plan steps a proposal card's continuation stands for (tool and goal
-- per step), so the turn that goes on after "Ausführen" follows the same
-- plan instead of depending on the model to plan again.
ALTER TABLE "assistant_proposal" ADD COLUMN IF NOT EXISTS "continuation_steps" jsonb;
