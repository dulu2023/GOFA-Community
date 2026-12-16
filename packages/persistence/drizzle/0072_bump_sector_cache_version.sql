-- Invalidate browser and server static-sector caches after normalizing
-- persisted species affinity values. The payload shape is unchanged, but
-- cached planet bonuses may contain the pre-migration 50%/100% values.
UPDATE sector_metadata
SET content_version = content_version || '-species-bonus-v2'
WHERE id = 'active'
  AND content_version NOT LIKE '%-species-bonus-v2';
