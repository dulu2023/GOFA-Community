import {useEffect,useRef,useState} from 'react';
import {RedemptionCodeResultSchema} from '@gofa/contracts';
import type {ApiClient} from '../../api/client.js';
import './credit-redemption.css';

export function CreditRedemptionDialog({client,onClose,onRedeemed}:{client:ApiClient;onClose():void;onRedeemed():Promise<unknown>}){
 const [code,setCode]=useState(''),[pending,setPending]=useState(false),[message,setMessage]=useState('');
 const busy=useRef(false),alive=useRef(true),dialog=useRef<HTMLElement>(null);
 useEffect(()=>{alive.current=true;const previous=document.activeElement as HTMLElement|null;dialog.current?.querySelector('input')?.focus();return()=>{alive.current=false;previous?.focus();};},[]);
 const submit=async()=>{
  if(busy.current||!code.trim())return;
  busy.current=true;setPending(true);setMessage('');
  try{
   const result=RedemptionCodeResultSchema.parse(await client.command('/api/redemption-codes',{code:code.trim()}));
   if(!alive.current)return;
   setCode('');setMessage(result.appliedNow?`兑换成功，获得 ${result.rewardCredits.toLocaleString('en-US')} 信用点`:'该兑换码已经领取过');
   try{await onRedeemed();}catch{if(alive.current)setMessage('兑换已确认，余额刷新失败，请重新连接后查看。');}
  }catch(e){if(alive.current)setMessage(e instanceof Error?e.message:'兑换失败，请稍后重试');}
  finally{busy.current=false;if(alive.current)setPending(false);}
 };
 return <div className="credit-redemption-backdrop"><section ref={dialog} className="credit-redemption-dialog" role="dialog" aria-modal="true" aria-label="兑换码" onKeyDown={event=>{
  if(event.key==='Escape'&&!busy.current){event.stopPropagation();onClose();}
  if(event.key==='Tab'){const controls=[...dialog.current!.querySelectorAll<HTMLElement>('input:not(:disabled),button:not(:disabled)')],first=controls[0],last=controls.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}}
 }}>
  <header><img src="/assets/preview-ui/commander/credit-mark.svg" alt=""/><h2>兑换码</h2><button aria-label="关闭兑换码" disabled={pending} onClick={onClose}><img src="/assets/preview-ui/carrier-controls/close.svg" alt=""/></button></header>
  <form onSubmit={event=>{event.preventDefault();void submit();}}><label htmlFor="credit-redemption-code">输入兑换码</label><input id="credit-redemption-code" maxLength={64} autoComplete="off" value={code} disabled={pending} onChange={event=>setCode(event.target.value)}/><p role="status">{message}</p><footer><button type="submit" disabled={pending||!code.trim()}>{pending?'兑换中':'兑换'}<img src="/assets/preview-ui/carrier-controls/confirm.svg" alt=""/></button></footer></form>
 </section></div>;
}
