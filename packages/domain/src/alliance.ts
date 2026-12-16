import type {AllianceRole} from '@gofa/contracts';
export const ALLIANCE_ROLES:AllianceRole[]=['member','seniorMember','officer','seniorOfficer','leader'];
export function canCreateAllianceConversation(role:AllianceRole|null){
 return role!==null&&ALLIANCE_ROLES.indexOf(role)>=1;
}
export function alliancePermissions(role:AllianceRole|null){
 const rank=role?ALLIANCE_ROLES.indexOf(role):-1;
 return {recruit:rank>=2,manage:rank>=3,edit:rank===4,diplomacy:rank>=3,dissolve:rank===4};
}
export function canManageAllianceMember(actor:AllianceRole,target:AllianceRole,action:'promote'|'demote'|'kick'|'transfer',self:boolean){
 if(self)return false;
 const a=ALLIANCE_ROLES.indexOf(actor),t=ALLIANCE_ROLES.indexOf(target);
 if(action==='transfer')return actor==='leader'&&target!=='leader';
 if(a<3||t>=a)return false;
 if(action==='promote')return t+1<a;
 if(action==='demote')return t>0;
 return true;
}
export function allianceCapacity(seniorOfficers:number,legacyFloor:number){return Math.max(legacyFloor,7*(1+Math.min(6,Math.max(0,seniorOfficers))));}
