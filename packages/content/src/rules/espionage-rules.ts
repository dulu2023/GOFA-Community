import { sliceEspionageRules as sliceEspionageRulesV1 } from "./slice-espionage-1.js";
import { sliceEspionageRulesV2 } from "./slice-espionage-2.js";

export { sliceEspionageRulesV1, sliceEspionageRulesV2 };

export type EspionageRules = typeof sliceEspionageRulesV1 | typeof sliceEspionageRulesV2;

export const currentEspionageRules = sliceEspionageRulesV2;

export function espionageRulesFor(ruleVersion: string): EspionageRules {
  if (ruleVersion === sliceEspionageRulesV1.ruleVersion) return sliceEspionageRulesV1;
  if (ruleVersion === sliceEspionageRulesV2.ruleVersion) return sliceEspionageRulesV2;
  throw new Error(`Unsupported espionage rule version: ${ruleVersion}`);
}
