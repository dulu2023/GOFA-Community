import type {AllianceRole} from '@gofa/contracts';

// The top promotion uses the existing atomic transfer command, never promote.
export function allianceMemberAction(action:'promote'|'demote'|'kick',role:AllianceRole):'promote'|'demote'|'kick'|'transfer'{
  return action==='promote'&&role==='seniorOfficer'?'transfer':action;
}
export function allianceLeadershipTransferCopy(name:string,role:AllianceRole|null|undefined){
  return `将首领移交给 ${name}。移交后你将成为${role==='seniorOfficer'?'高级军官，联盟容量不变':'普通成员'}。确认继续？`;
}
