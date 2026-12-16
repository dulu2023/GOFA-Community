ALTER TABLE "structure_jobs"
  ADD COLUMN "xp_rule_version" text,
  ADD COLUMN "xp_event_kind" text,
  ADD COLUMN "xp_repeat_key" text,
  ADD COLUMN "xp_base_xp" integer,
  ADD COLUMN "xp_band_base_xp" integer,
  ADD COLUMN "xp_eligible_for_catch_up" boolean;
--> statement-breakpoint
ALTER TABLE "structure_function_jobs"
  ADD COLUMN "xp_rule_version" text,
  ADD COLUMN "xp_event_kind" text,
  ADD COLUMN "xp_repeat_key" text,
  ADD COLUMN "xp_base_xp" integer,
  ADD COLUMN "xp_band_base_xp" integer,
  ADD COLUMN "xp_eligible_for_catch_up" boolean;
--> statement-breakpoint
ALTER TABLE "mothership_refit_jobs"
  ADD COLUMN "xp_rule_version" text,
  ADD COLUMN "xp_event_kind" text,
  ADD COLUMN "xp_repeat_key" text,
  ADD COLUMN "xp_base_xp" integer,
  ADD COLUMN "xp_band_base_xp" integer,
  ADD COLUMN "xp_eligible_for_catch_up" boolean;
--> statement-breakpoint
ALTER TABLE "mothership_blueprint_jobs"
  ADD COLUMN "xp_rule_version" text,
  ADD COLUMN "xp_event_kind" text,
  ADD COLUMN "xp_repeat_key" text,
  ADD COLUMN "xp_base_xp" integer,
  ADD COLUMN "xp_band_base_xp" integer,
  ADD COLUMN "xp_eligible_for_catch_up" boolean;
--> statement-breakpoint
ALTER TABLE "structure_jobs" ADD CONSTRAINT "structure_jobs_xp_metadata_check" CHECK ((
  "xp_rule_version" is null and "xp_event_kind" is null and "xp_repeat_key" is null
  and "xp_base_xp" is null and "xp_band_base_xp" is null and "xp_eligible_for_catch_up" is null
) or (
  "xp_rule_version" is not null and char_length("xp_rule_version") > 0
  and "xp_event_kind" is not null and char_length("xp_event_kind") > 0
  and "xp_repeat_key" is not null and char_length("xp_repeat_key") > 0
  and "xp_base_xp" is not null and "xp_base_xp" >= 0
  and "xp_band_base_xp" is not null and "xp_band_base_xp" >= 0
  and "xp_eligible_for_catch_up" is not null
));
--> statement-breakpoint
ALTER TABLE "structure_function_jobs" ADD CONSTRAINT "structure_function_jobs_xp_metadata_check" CHECK ((
  "xp_rule_version" is null and "xp_event_kind" is null and "xp_repeat_key" is null
  and "xp_base_xp" is null and "xp_band_base_xp" is null and "xp_eligible_for_catch_up" is null
) or (
  "xp_rule_version" is not null and char_length("xp_rule_version") > 0
  and "xp_event_kind" is not null and char_length("xp_event_kind") > 0
  and "xp_repeat_key" is not null and char_length("xp_repeat_key") > 0
  and "xp_base_xp" is not null and "xp_base_xp" >= 0
  and "xp_band_base_xp" is not null and "xp_band_base_xp" >= 0
  and "xp_eligible_for_catch_up" is not null
));
--> statement-breakpoint
ALTER TABLE "mothership_refit_jobs" ADD CONSTRAINT "mothership_refit_jobs_xp_metadata_check" CHECK ((
  "xp_rule_version" is null and "xp_event_kind" is null and "xp_repeat_key" is null
  and "xp_base_xp" is null and "xp_band_base_xp" is null and "xp_eligible_for_catch_up" is null
) or (
  "xp_rule_version" is not null and char_length("xp_rule_version") > 0
  and "xp_event_kind" is not null and char_length("xp_event_kind") > 0
  and "xp_repeat_key" is not null and char_length("xp_repeat_key") > 0
  and "xp_base_xp" is not null and "xp_base_xp" >= 0
  and "xp_band_base_xp" is not null and "xp_band_base_xp" >= 0
  and "xp_eligible_for_catch_up" is not null
));
--> statement-breakpoint
ALTER TABLE "mothership_blueprint_jobs" ADD CONSTRAINT "mothership_blueprint_jobs_xp_metadata_check" CHECK ((
  "xp_rule_version" is null and "xp_event_kind" is null and "xp_repeat_key" is null
  and "xp_base_xp" is null and "xp_band_base_xp" is null and "xp_eligible_for_catch_up" is null
) or (
  "xp_rule_version" is not null and char_length("xp_rule_version") > 0
  and "xp_event_kind" is not null and char_length("xp_event_kind") > 0
  and "xp_repeat_key" is not null and char_length("xp_repeat_key") > 0
  and "xp_base_xp" is not null and "xp_base_xp" >= 0
  and "xp_band_base_xp" is not null and "xp_band_base_xp" >= 0
  and "xp_eligible_for_catch_up" is not null
));
