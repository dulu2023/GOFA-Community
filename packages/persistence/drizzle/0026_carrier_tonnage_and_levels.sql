ALTER TABLE "fleets" ADD COLUMN "carrier_level" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "fleets" ADD COLUMN "carrier_godstone_type" text;--> statement-breakpoint
update fleets set carrier_model = case
  when carrier_model in ('MK 1', 'MK I', '一型航母', 'carrierMk1') then 'carrierMk1'
  when carrier_model in ('MK 2', 'MK II', '二型航母', 'carrierMk2') then 'carrierMk2'
  when carrier_model in ('MK 3', 'MK III', '三型航母', 'carrierMk3') then 'carrierMk3'
  else carrier_model
end;--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_carrier_level_check" CHECK ("fleets"."carrier_level" between 0 and 20);--> statement-breakpoint
ALTER TABLE "fleets" ADD CONSTRAINT "fleets_carrier_godstone_type_check" CHECK ("fleets"."carrier_godstone_type" is null or "fleets"."carrier_godstone_type" in ('redGodstone', 'yellowGodstone', 'blueGodstone'));
