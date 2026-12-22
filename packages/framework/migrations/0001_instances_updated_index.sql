CREATE INDEX IF NOT EXISTS "instances_updated_idx" ON "workflow"."instances" USING btree ("updated_at","id");
