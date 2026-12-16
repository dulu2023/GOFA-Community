import {useCallback,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {DevelopmentJobClaimEnvelope} from '@gofa/contracts';
import type {PlaytestPlayer} from '../../features/session/PlaytestEntry.js';
import type {ClaimPosition,XpClaimFeedbackEvent} from '../../components/XpClaimFeedback.js';

export function useOriginalExperience(player:Pick<PlaytestPlayer,'id'|'commanderSeasonId'|'totalXpUnits'|'commanderLevel'>){
  const identity=`${player.id}:${player.commanderSeasonId??''}`;
  const binding=useMemo(()=>({identity,seen:new Set<string>(),level:player.commanderLevel??1}),[identity]);
  const active=useRef<typeof binding|null>(binding);
  useLayoutEffect(()=>{active.current=binding;return()=>{active.current=null;};},[binding]);
  const [claimed,setClaimed]=useState<{identity:string;commander:DevelopmentJobClaimEnvelope['receipt']['commander']}|null>(null);
  const [effect,setEffect]=useState<{identity:string;event:XpClaimFeedbackEvent}|null>(null);
  const [promotion,setPromotion]=useState<{identity:string;level:number}|null>(null);
  const sequence=useRef(0);
  const clearFeedback=useCallback(()=>setEffect(null),[]);
  const clearPromotion=useCallback(()=>setPromotion(null),[]);
  const onClaim=useCallback((claim:DevelopmentJobClaimEnvelope,position?:ClaimPosition)=>{
    if(active.current!==binding||(player.commanderSeasonId&&claim.receipt.commander.seasonId!==player.commanderSeasonId))return;
    const {receipt}=claim;
    const previousLevel=Math.max(binding.level,player.commanderLevel??1);
    binding.level=Math.max(previousLevel,receipt.commander.commanderLevel);
    setClaimed(previous=>previous?.identity===identity&&previous.commander.stateVersion>=receipt.commander.stateVersion?previous:{identity,commander:receipt.commander});
    const key=`${receipt.commander.seasonId}:${receipt.jobId}`;
    if(!claim.appliedNow||receipt.displayXpAward<=0||binding.seen.has(key))return;
    binding.seen.add(key);
    if(receipt.commander.commanderLevel>previousLevel)setPromotion({identity,level:receipt.commander.commanderLevel});
    if(position)setEffect({identity,event:{id:++sequence.current,amount:receipt.displayXpAward,position}});
  },[binding,identity,player.commanderSeasonId,player.commanderLevel]);
  const current=claimed?.identity===identity?claimed.commander:null;
  const experience=current&&current.totalXpUnits>(player.totalXpUnits??0)?current:{totalXpUnits:player.totalXpUnits??0,commanderLevel:player.commanderLevel??1};
  return {experience,onClaim,feedback:effect?.identity===identity?effect.event:null,clearFeedback,promotion:promotion?.identity===identity?promotion.level:null,clearPromotion};
}
