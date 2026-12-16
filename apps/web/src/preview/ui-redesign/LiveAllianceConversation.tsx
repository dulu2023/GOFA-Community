import {useCallback,useEffect,useRef,useState} from 'react';
import {Mail} from 'lucide-react';
import {AllianceCenterSchema,AllianceConversationSchema,type AllianceConversation} from '@gofa/contracts';
import type {ApiClient} from '../../api/client.js';
import {Title,SectionHeading} from './LegacyPanelChrome.js';
import './original-information.css';

/** This view lives in Information > Alliance, never in the alliance member page. */
export function LiveAllianceConversation({client,viewerId,id,onCreated,onBack,onRead}:{client:ApiClient;viewerId:string;id:string|null;onCreated(id:string):void;onBack():void;onRead():void}){
 const [members,setMembers]=useState<Array<{playerId:string;name:string}>>([]),[chosen,setChosen]=useState<string[]>([]),[title,setTitle]=useState(''),[body,setBody]=useState('');
 const [room,setRoom]=useState<AllianceConversation|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[loaded,setLoaded]=useState(false);
 const [confirmDelete,setConfirmDelete]=useState(false);
 const pending=useRef(false),alive=useRef(true),retry=useRef<{fingerprint:string;commandId:string}|null>(null),readCallback=useRef(onRead),sequence=useRef(0);
 readCallback.current=onRead;
 const backCallback=useRef(onBack);backCallback.current=onBack;
 const refresh=useCallback(async()=>{
  if(pending.current)return;
  const request=++sequence.current;
  if(!id){const center=AllianceCenterSchema.parse(await client.query('/api/alliance-center',{cache:'no-store'}));if(alive.current&&request===sequence.current){setMembers(center.members.filter(m=>m.playerId!==viewerId));setLoaded(true);}return;}
  let next:AllianceConversation;
  try{next=AllianceConversationSchema.parse(await client.query(`/api/alliance-conversations/${encodeURIComponent(id)}`,{cache:'no-store'}));}
  catch(e){
   if(e&&typeof e==='object'&&'code' in e&&e.code==='CONVERSATION_NOT_FOUND'){
    if(alive.current&&request===sequence.current){++sequence.current;setRoom(null);setLoaded(false);readCallback.current();backCallback.current();}
    return;
   }
   throw e;
  }
  if(!alive.current||request!==sequence.current)return;
  setRoom(next);setLoaded(true);
  if(next.unread){await client.command(`/api/alliance-conversations/${encodeURIComponent(id)}/read`,{sequence:next.lastSequence});if(alive.current)readCallback.current();}
 },[client,id,viewerId]);
 useEffect(()=>{alive.current=true;const load=()=>{void refresh().catch(e=>{if(alive.current)setError(e instanceof Error?e.message:'对话读取失败');});};load();const timer=id?window.setInterval(load,3000):undefined;return()=>{alive.current=false;++sequence.current;if(timer)clearInterval(timer);};},[refresh,id]);
 const submit=async()=>{
  if(pending.current||!loaded||(!id&&!title.trim())||(id&&!body.trim()))return;
  pending.current=true;setBusy(true);setError('');
  const data=id?{conversationId:id,body:body.trim()}:{title:title.trim(),memberIds:[...chosen].sort()};
  const fingerprint=JSON.stringify(data);
  if(retry.current?.fingerprint!==fingerprint)retry.current={fingerprint,commandId:crypto.randomUUID()};
  try{const result=await client.command<{id:string}>('/api/alliance-conversations',{...data,commandId:retry.current.commandId});retry.current=null;if(!alive.current)return;if(!id)onCreated(result.id);else{setBody('');pending.current=false;await refresh();readCallback.current();}}
  catch(e){if(alive.current)setError(e instanceof Error?e.message:'发送失败');}
  finally{pending.current=false;if(alive.current)setBusy(false);}
 };
 const dissolve=async()=>{
  if(!id||!room?.canDelete||pending.current)return;
  pending.current=true;setBusy(true);setError('');++sequence.current;
  try{await client.command(`/api/alliance-conversations/${encodeURIComponent(id)}/dissolve`,{});if(alive.current){readCallback.current();onBack();}}
  catch(e){if(alive.current)setError(e instanceof Error?e.message:'解散失败，请重试');}
  finally{pending.current=false;if(alive.current)setBusy(false);}
 };
 return <section className="legacy-panel-content legacy-reports original-information original-conversation" aria-label={id?'联盟群聊':'新对话'}>
  <Title icon={Mail} title={id?room?.title??'对话':'新对话'} closeLabel="返回联盟对话列表" onClose={onBack}/>
  {error&&<p role="alert">{error}<button onClick={()=>{setError('');void refresh().catch(e=>setError(String(e)));}}>重新读取</button></p>}
  {!loaded&&<p role="status">正在读取…</p>}
  {!id?<form className="original-info-compose" onSubmit={e=>{e.preventDefault();void submit();}}>
   <label>对话名称<input value={title} maxLength={100} required onChange={e=>setTitle(e.target.value)}/></label>
   <SectionHeading>成员</SectionHeading>
   <label className="conversation-member"><input type="checkbox" aria-label="全选成员" checked={members.length>0&&chosen.length===members.length} disabled={!members.length||busy} onChange={e=>setChosen(e.target.checked?members.map(m=>m.playerId):[])}/>全选</label>
   <div className="conversation-member-list">{members.map(m=><label className="conversation-member" key={m.playerId}><input type="checkbox" checked={chosen.includes(m.playerId)} disabled={busy} onChange={e=>setChosen(ids=>e.target.checked?[...ids,m.playerId]:ids.filter(v=>v!==m.playerId))}/>{m.name}</label>)}</div>
   <footer><span>你将自动加入此对话</span><button disabled={busy||!loaded||!title.trim()} type="submit">创建<img src="/assets/preview-ui/carrier-controls/confirm.svg" alt=""/></button></footer>
  </form>:<>
   <div className="conversation-messages" role="log" aria-label="群聊消息" aria-live="polite">{room?.messages.map(m=><article key={m.id} className={m.senderId===viewerId?'is-own':''}><header><strong>{m.sender}</strong><time>{new Date(m.createdAt).toLocaleString('zh-CN')}</time></header><p><GameText text={m.body}/></p></article>)}</div>
   <form className="conversation-reply original-info-compose" onSubmit={e=>{e.preventDefault();void submit();}}><label>消息<textarea aria-label="群聊消息正文" maxLength={5000} value={body} onChange={e=>setBody(e.target.value)} disabled={busy}/></label><footer>{room?.canDelete?<button className="conversation-delete" type="button" aria-label="删除群聊" disabled={busy} onClick={()=>setConfirmDelete(true)}><img src="/assets/preview-ui/carrier-controls/delete.svg" alt=""/>删除</button>:<span/>}<button type="submit" disabled={busy||!loaded||!body.trim()}>发送<img src="/assets/preview-ui/carrier-controls/confirm.svg" alt=""/></button></footer></form>
  </>}
  {confirmDelete&&<div className="conversation-confirm-backdrop"><section role="dialog" aria-modal="true" aria-label="解散群聊" className="conversation-confirm"><h3>解散群聊</h3><p>确认解散“{room?.title}”？所有成员都将无法查看或继续发送消息。</p>{error&&<p role="alert">{error}</p>}<footer><button autoFocus type="button" disabled={busy} onClick={()=>setConfirmDelete(false)}>取消</button><button type="button" disabled={busy} onClick={()=>void dissolve()}>确认解散</button></footer></section></div>}
 </section>;
}
import {GameText} from './GameText.js';
