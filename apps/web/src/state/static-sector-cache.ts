import {
  SectorDynamicStateSchema,
  SectorSnapshotSchema,
  StaticPlanetSchema,
  StaticSectorSnapshotSchema,
  StaticStarSystemSchema,
  PlanetViewSchema,
  SystemViewSnapshotSchema,
  type SectorDynamicState,
  type PlanetView,
  type StaticPlanet,
  type SectorSnapshot,
  type StaticSectorSnapshot,
  type StaticStarSystem,
  type SystemViewSnapshot
} from "@gofa/contracts";
import { sha256Hex, verifyContentHash, verifyStaticSectorIntegrity } from "./static-sector-integrity.js";

const DATABASE_NAME = "gofa-static-sector";
const DATABASE_VERSION = 1;
const STORE_NAME = "snapshots";

type StoredRecord = {
  key: string;
  value: unknown;
  contentHash?: string;
};

type CacheReadOptions = {
  requireIntegrity?: boolean;
};

function systemCacheKey(contentVersion: string, systemId: string): string {
  return `system:${contentVersion}:${systemId}`;
}

function planetCacheKey(contentVersion: string, planetId: string): string {
  return `planet:${contentVersion}:${planetId}`;
}

function indexedDbFactory(): IDBFactory | null {
  return typeof globalThis.indexedDB === "undefined" ? null : globalThis.indexedDB;
}

function openDatabase(): Promise<IDBDatabase> {
  const factory = indexedDbFactory();
  if (!factory) return Promise.reject(new Error("INDEXED_DB_UNAVAILABLE"));

  return new Promise((resolve, reject) => {
    const request = factory.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("INDEXED_DB_OPEN_FAILED"));
  });
}

export async function readStaticSectorCache(
  key: string,
  options: CacheReadOptions = {}
): Promise<StaticSectorSnapshot | null> {
  try {
    const database = await openDatabase();
    return await new Promise<StaticSectorSnapshot | null>((resolve, reject) => {
      const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key);
      request.onsuccess = () => {
        const stored = request.result as StoredRecord | undefined;
        if (!stored) {
          resolve(null);
          database.close();
          return;
        }
        const parsed = StaticSectorSnapshotSchema.parse(stored.value);
        void (async () => {
          const valid = parsed.contentHash
            ? await verifyStaticSectorIntegrity(parsed, { requireHash: options.requireIntegrity })
            : await verifyContentHash(parsed, stored.contentHash, { requireHash: options.requireIntegrity });
          resolve(valid ? parsed : null);
          database.close();
        })().catch(() => {
          resolve(null);
          database.close();
        });
      };
      request.onerror = () => {
        database.close();
        reject(request.error ?? new Error("INDEXED_DB_READ_FAILED"));
      };
    });
  } catch {
    return null;
  }
}

async function readStaticRecord<T>(
  key: string,
  parse: (value: unknown) => T,
  options: CacheReadOptions = {}
): Promise<T | null> {
  try {
    const database = await openDatabase();
    return await new Promise<T | null>((resolve, reject) => {
      const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(key);
      request.onsuccess = () => {
        const stored = request.result as StoredRecord | undefined;
        if (!stored) {
          resolve(null);
          database.close();
          return;
        }
        const parsed = parse(stored.value);
        void verifyContentHash(parsed, stored.contentHash, { requireHash: options.requireIntegrity }).then((valid) => {
          resolve(valid ? parsed : null);
          database.close();
        }).catch(() => {
          resolve(null);
          database.close();
        });
      };
      request.onerror = () => {
        database.close();
        reject(request.error ?? new Error("INDEXED_DB_READ_FAILED"));
      };
    });
  } catch {
    return null;
  }
}

export function readStaticSystemCache(
  contentVersion: string,
  systemId: string,
  options: CacheReadOptions = {}
): Promise<StaticStarSystem | null> {
  return readStaticRecord(
    systemCacheKey(contentVersion, systemId),
    (value) => StaticStarSystemSchema.parse(value),
    options
  );
}

export function readStaticPlanetCache(
  contentVersion: string,
  planetId: string,
  options: CacheReadOptions = {}
): Promise<StaticPlanet | null> {
  return readStaticRecord(
    planetCacheKey(contentVersion, planetId),
    (value) => StaticPlanetSchema.parse(value),
    options
  );
}

export async function writeStaticSectorCache(
  key: string,
  snapshot: StaticSectorSnapshot
): Promise<void> {
  try {
    const parsed = StaticSectorSnapshotSchema.parse(snapshot);
    const previousActive = await readStaticSectorCache("sector:active");
    const database = await openDatabase();
    const sectorHash = parsed.contentHash ?? await sha256Hex(parsed).catch(() => undefined);
    const records: StoredRecord[] = [{ key, value: parsed, contentHash: sectorHash }];
    if (key !== "sector:active") records.push({ key: "sector:active", value: parsed, contentHash: sectorHash });
    for (const system of parsed.systems) {
      records.push({
        key: systemCacheKey(parsed.contentVersion, system.id),
        value: system,
        contentHash: await sha256Hex(system).catch(() => undefined)
      });
      for (const planet of system.planets) {
        records.push({
          key: planetCacheKey(parsed.contentVersion, planet.id),
          value: planet,
          contentHash: await sha256Hex(planet).catch(() => undefined)
        });
      }
    }
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      let remaining = records.length;
      for (const record of records) {
        const request = store.put(record, record.key);
        request.onsuccess = () => {
          remaining -= 1;
          if (remaining === 0) resolve();
        };
        request.onerror = () => reject(request.error ?? new Error("INDEXED_DB_WRITE_FAILED"));
      }
      transaction.onabort = () => reject(transaction.error ?? new Error("INDEXED_DB_WRITE_FAILED"));
    });
    database.close();
    await pruneStaticSectorCache(parsed.contentVersion, previousActive?.contentVersion);
  } catch {
    // A browser without IndexedDB or with a blocked store should still load from the network.
  }
}

/** Keep the active snapshot and one previous version for rollback; remove stale topology records. */
export async function pruneStaticSectorCache(
  activeVersion: string,
  previousVersion?: string
): Promise<void> {
  try {
    const database = await openDatabase();
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAllKeys();
      request.onsuccess = () => resolve(request.result ?? []);
      request.onerror = () => reject(request.error ?? new Error("INDEXED_DB_KEYS_FAILED"));
    });
    const versions = new Set([activeVersion]);
    if (previousVersion && previousVersion !== activeVersion) versions.add(previousVersion);
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      for (const key of keys) {
        const value = String(key);
        if (value === "sector:active") continue;
        const version = value.startsWith("sector:") ? value.slice(7) : value.startsWith("system:") ? value.split(":")[1] : value.startsWith("planet:") ? value.split(":")[1] : null;
        if (version && !versions.has(version)) store.delete(key);
      }
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("INDEXED_DB_DELETE_FAILED"));
    });
    database.close();
  } catch {
    // Cache maintenance must never block gameplay startup.
  }
}

export function mergeSectorState(
  staticSnapshot: StaticSectorSnapshot,
  dynamicState: SectorDynamicState
): SectorSnapshot {
  const staticParsed = StaticSectorSnapshotSchema.parse(staticSnapshot);
  const dynamicParsed = SectorDynamicStateSchema.parse(dynamicState);
  if (
    staticParsed.seed !== dynamicParsed.seed
    || staticParsed.contentVersion !== dynamicParsed.contentVersion
  ) {
    throw new Error("SECTOR_VERSION_MISMATCH");
  }

  const overlays = new Map(dynamicParsed.planets.map((planet) => [planet.planetId, planet]));
  return SectorSnapshotSchema.parse({
    seed: staticParsed.seed,
    contentVersion: staticParsed.contentVersion,
    systems: staticParsed.systems.map((system) => ({
      ...system,
      planets: system.planets.map((planet) => {
        const overlay = overlays.get(planet.id);
        return {
          ...planet,
          ownerId: overlay?.ownerId ?? null,
          ...(overlay?.protection === undefined ? {} : { protection: overlay.protection })
        };
      })
    }))
  });
}

export function buildStaticSystemView(
  system: StaticStarSystem,
  viewerId: string
): SystemViewSnapshot {
  return SystemViewSnapshotSchema.parse({
    viewer: { playerId: viewerId, allianceId: null },
    system: {
      ...system,
      planets: system.planets.map((planet) => ({ ...planet, ownerId: null }))
    },
    planetIdentities: []
  });
}

export function buildStaticPlanetView(planet: StaticPlanet): PlanetView {
  return PlanetViewSchema.parse({
    planet: { ...planet, ownerId: null },
    economy: null,
    intelligence: null
  });
}
