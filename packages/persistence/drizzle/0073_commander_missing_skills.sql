ALTER TABLE commander_skill_allocation_receipts
  DROP CONSTRAINT commander_skill_allocation_receipts_skill_key_check;
--> statement-breakpoint
ALTER TABLE commander_skill_allocation_receipts
  ADD CONSTRAINT commander_skill_allocation_receipts_skill_key_check
  CHECK (skill_key IN ('metalSpecialist', 'gasSpecialist', 'crystalSpecialist', 'bargaining',
    'storageSpecialist', 'smuggler', 'planetaryConstruction', 'engineer',
    'governance', 'supremeCommand', 'aquadron', 'cartography', 'sharpShooter'));
