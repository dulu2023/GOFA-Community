import {resourceTradeRules} from '@gofa/content/resource-trade-rules';
import {commanderSkillRules} from '@gofa/content/commander-skill-rules';

export type ResourceTradeRate={ruleVersion:'trade-ratio-2';numerator:number;denominator:number};
function integer(value:number,minimum:number,label:string){
  if(!Number.isSafeInteger(value)||value<minimum)throw new RangeError(`${label} must be a safe integer >= ${minimum}`);
}
function gcd(a:number,b:number):number{return b===0?a:gcd(b,a%b);}
export function resourceTradeRate(combinedLevel:number,bargainingMultiplierPpm=1_000_000):ResourceTradeRate{
  integer(combinedLevel,0,'Trade center levels');
  integer(bargainingMultiplierPpm,1,'Bargaining multiplier');
  // No-center snapshots remain readable; the command separately requires a center.
  const level=Math.max(1,Math.min(20,combinedLevel));
  const ratio=resourceTradeRules.soldPerHundredByLevel[level-1]!;
  let n=100n*BigInt(bargainingMultiplierPpm),d=BigInt(ratio)*1_000_000n;
  const cap=BigInt(commanderSkillRules.maximumTradeYieldBasisPoints);
  if(n*10_000n>d*cap){n=cap;d=10_000n;}
  const divisor=gcd(Number(n),Number(d));
  return {ruleVersion:resourceTradeRules.ruleVersion,numerator:Number(n)/divisor,denominator:Number(d)/divisor};
}
/** Round only the final resource amount, never an intermediate basis-point rate. */
export function resourceTradeProceeds(amount:number,rate:Pick<ResourceTradeRate,'numerator'|'denominator'>):number{
  integer(amount,0,'Sold amount');integer(rate.numerator,1,'Rate numerator');integer(rate.denominator,1,'Rate denominator');
  if(rate.numerator>rate.denominator)throw new RangeError('Trade cannot create resources');
  return Number(BigInt(amount)*BigInt(rate.numerator)/BigInt(rate.denominator));
}
export function resourceTradeYieldBasisPoints(rate:ResourceTradeRate):number{return resourceTradeProceeds(10_000,rate);}
