import {randomUUID,createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {AllianceConversationCommandSchema,AllianceConversationSchema,AllianceConversationSummarySchema,AllianceRoleSchema} from '@gofa/contracts';
import {canCreateAllianceConversation} from '@gofa/domain';
import type {Database} from './db.js';
import {AllianceError} from './alliance-management.js';
import {lockAllianceGovernanceShared} from './alliance-lock.js';
type Tx=Parameters<Parameters<Database['orm']['transaction']>[0]>[0];
const access=(viewer:string)=>sql`p.player_id=${viewer} and m.alliance_id=c.alliance_id and p.membership_since=coalesce(o.joined_at,'epoch'::timestamptz) and coalesce(g.flag,'')<>'dissolved'`;
const joins=sql`from alliance_conversations c join alliance_conversation_participants p on p.conversation_id=c.id join alliance_members m on m.player_id=p.player_id left join alliance_offices o on o.player_id=p.player_id left join alliance_governance g on g.alliance_id=c.alliance_id join players creator on creator.id=c.creator_id`;
const fields=sql`c.id,c.title,creator.name as sender,c.updated_at::text as "updatedAt",c.last_sequence as "lastSequence",p.read_sequence<c.last_sequence as unread,c.creator_id as "creatorId",coalesce(o.role,'member') as "viewerRole"`;
// Apply only after membership and conversation participation have been verified.
function canDissolveConversation(viewer:string,room:Record<string,unknown>){
 return room.creatorId===viewer||room.viewerRole==='leader'||room.viewerRole==='seniorOfficer';
}
async function summaries(tx:Tx,viewer:string,id?:string){return tx.execute(sql`select ${fields} ${joins} where ${access(viewer)} ${id?sql`and c.id=${id}`:sql``} order by c.updated_at desc,c.id`);}
export async function listAllianceConversations(db:Database,viewer:string){return db.orm.transaction(async tx=>(await summaries(tx,viewer)).map(r=>AllianceConversationSummarySchema.parse(r)));}
export async function readAllianceConversation(db:Database,viewer:string,id:string){
 return db.orm.transaction(async tx=>{
  await lockAllianceGovernanceShared(tx);
  const [summary]=await summaries(tx,viewer,id);if(!summary)throw new AllianceError('CONVERSATION_NOT_FOUND','对话不存在或已失去访问权限',404);
  const rows=await tx.execute(sql`select x.id,x.sender_id as "senderId",u.name as sender,x.body,x.created_at::text as "createdAt",x.sequence from alliance_conversation_messages x join players u on u.id=x.sender_id where conversation_id=${id} order by sequence`);
  return AllianceConversationSchema.parse({...summary,canDelete:canDissolveConversation(viewer,summary),messages:rows});
 });
}
export async function markAllianceConversationRead(db:Database,viewer:string,id:string,sequence:number){
 if(!Number.isSafeInteger(sequence)||sequence<0||sequence>2147483647)throw new AllianceError('INVALID_INPUT','无效的消息序号',400);
 return db.orm.transaction(async tx=>{await lockAllianceGovernanceShared(tx);const [row]=await summaries(tx,viewer,id);if(!row)throw new AllianceError('CONVERSATION_NOT_FOUND','对话不可用',404);
  const last=Number(row.lastSequence); await tx.execute(sql`update alliance_conversation_participants set read_sequence=greatest(read_sequence,least(${sequence}::integer,${last}::integer)) where conversation_id=${id} and player_id=${viewer}`);return {ok:true};});
}
export async function sendAllianceConversation(db:Database,viewer:string,raw:unknown,now:Date){
 // Upgrade compatibility is restricted to existing receipts. Never recreate
 // the old implicit all-member room for a new legacy-shaped request.
 if(raw&&typeof raw==='object'&&'commandId' in raw&&typeof raw.commandId==='string'){
  const old=raw as {commandId:string;conversationId?:string;title?:string;body?:string;memberIds?:unknown};
  if(old.memberIds===undefined){
   const receipt=await db.orm.transaction(async tx=>{
    await lockAllianceGovernanceShared(tx);
    const [row]=await tx.execute(sql`select conversation_id,fingerprint from alliance_conversation_messages where sender_id=${viewer} and command_id=${old.commandId}`);
    if(!row)return null;
    const legacy=createHash('sha256').update(JSON.stringify([old.conversationId??null,typeof old.title==='string'?old.title.trim():old.title??null,typeof old.body==='string'?old.body.trim():old.body])).digest('hex');
    if(row.fingerprint!==legacy)return null;
    if(!(await summaries(tx,viewer,row.conversation_id as string)).length)throw new AllianceError('CONVERSATION_NOT_FOUND','对话不可用',404);
    return {id:row.conversation_id as string};
   });
   if(receipt)return receipt;
  }
 }
 const parsed=AllianceConversationCommandSchema.safeParse(raw);
 if(!parsed.success)throw new AllianceError('INVALID_INPUT','请检查对话名称、成员和正文',400);
 const command=parsed.data;
 const memberIds=[...new Set([viewer,...(command.memberIds??[])])].sort();
 const fingerprint=createHash('sha256').update(JSON.stringify([command.conversationId??null,command.title??null,command.body??null,command.memberIds?memberIds:null])).digest('hex');
 return db.orm.transaction(async tx=>{
  await lockAllianceGovernanceShared(tx);
  // Serialize message writes with dissolution before checking participation.
  if(command.conversationId)await tx.execute(sql`select id from alliance_conversations where id=${command.conversationId} for update`);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`alliance-message:${viewer}:${command.commandId}`},0))`);
  const [membership]=await tx.execute(sql`select m.alliance_id,coalesce(o.role,'member') as role from alliance_members m left join alliance_offices o on o.player_id=m.player_id left join alliance_governance g on g.alliance_id=m.alliance_id where m.player_id=${viewer} and coalesce(g.flag,'')<>'dissolved'`);
  if(!membership)throw new AllianceError('ALLIANCE_NOT_MEMBER','请先加入联盟',403);
  const receiptKey=`conversation:${command.commandId}`;
  const [createdReceipt]=await tx.execute(sql`select fingerprint,result from alliance_command_receipts where actor_id=${viewer} and command_id=${receiptKey}`);
  if(createdReceipt){if(createdReceipt.fingerprint!==fingerprint)throw new AllianceError('IDEMPOTENCY_CONFLICT','命令编号已使用');const id=(createdReceipt.result as {conversationId:string}).conversationId;if(!(await summaries(tx,viewer,id)).length)throw new AllianceError('CONVERSATION_NOT_FOUND','对话不可用',404);return {id};}
  const [receipt]=await tx.execute(sql`select conversation_id,fingerprint from alliance_conversation_messages where sender_id=${viewer} and command_id=${command.commandId}`);
  if(receipt){if(receipt.fingerprint!==fingerprint)throw new AllianceError('IDEMPOTENCY_CONFLICT','命令编号已使用');if(!(await summaries(tx,viewer,receipt.conversation_id as string)).length)throw new AllianceError('CONVERSATION_NOT_FOUND','对话不可用',404);return {id:receipt.conversation_id as string};}
  let id=command.conversationId;
  if(id){if(!(await summaries(tx,viewer,id)).length)throw new AllianceError('CONVERSATION_NOT_FOUND','对话不可用',404);}
  else{
   if(!canCreateAllianceConversation(AllianceRoleSchema.parse(membership.role)))throw new AllianceError('CONVERSATION_FORBIDDEN','高级成员及以上才能创建群聊',403);
   if(!command.title)throw new AllianceError('INVALID_INPUT','请输入对话主题',400);id=randomUUID();
   const selected=await tx.execute(sql`select player_id from alliance_members where alliance_id=${membership.alliance_id as string} and player_id in (select jsonb_array_elements_text(${JSON.stringify(memberIds)}::jsonb))`);
   if(selected.length!==memberIds.length)throw new AllianceError('INVALID_INPUT','所选成员已不属于当前联盟，请重新选择',400);
   await tx.execute(sql`insert into alliance_conversations(id,alliance_id,title,creator_id,created_at,updated_at) values(${id},${membership.alliance_id as string},${command.title},${viewer},${now.toISOString()},${now.toISOString()})`);
   await tx.execute(sql`insert into alliance_conversation_participants(conversation_id,player_id,membership_since) select ${id},m.player_id,coalesce(o.joined_at,'epoch'::timestamptz) from alliance_members m left join alliance_offices o on o.player_id=m.player_id where m.alliance_id=${membership.alliance_id as string} and m.player_id in (select jsonb_array_elements_text(${JSON.stringify(memberIds)}::jsonb))`);
  }
  if(command.body){
  const [sequence]=await tx.execute(sql`update alliance_conversations set last_sequence=last_sequence+1,updated_at=${now.toISOString()} where id=${id} returning last_sequence`);
  const messageId=randomUUID();
  await tx.execute(sql`insert into alliance_conversation_messages(id,conversation_id,sender_id,body,created_at,sequence,command_id,fingerprint) values(${messageId},${id},${viewer},${command.body},${now.toISOString()},${sequence!.last_sequence as number},${command.commandId},${fingerprint})`);
  await tx.execute(sql`update alliance_conversation_participants set read_sequence=${sequence!.last_sequence as number} where conversation_id=${id} and player_id=${viewer}`);
  }
  await tx.execute(sql`insert into alliance_command_receipts(actor_id,command_id,fingerprint,result,created_at) values(${viewer},${receiptKey},${fingerprint},${JSON.stringify({conversationId:id})}::jsonb,${now.toISOString()})`);
  return {id};
 });
}

/** Remove all participation, retaining the archived room/messages for recovery. */
export async function dissolveAllianceConversation(db:Database,viewer:string,id:string,now:Date){
 return db.orm.transaction(async tx=>{
  await lockAllianceGovernanceShared(tx);
  await tx.execute(sql`select id from alliance_conversations where id=${id} for update`);
  const receiptKey=`conversation-dissolved:${id}`;
  const [receipt]=await tx.execute(sql`select command_id from alliance_command_receipts where actor_id=${viewer} and command_id=${receiptKey}`);
  if(receipt)return {ok:true};
  const [room]=await summaries(tx,viewer,id);
  if(!room)throw new AllianceError('CONVERSATION_NOT_FOUND','对话不存在或已失去访问权限',404);
  if(!canDissolveConversation(viewer,room))throw new AllianceError('CONVERSATION_FORBIDDEN','只有创建者、首领或高级军官可以解散群聊',403);
  await tx.execute(sql`delete from alliance_conversation_participants where conversation_id=${id}`);
  await tx.execute(sql`insert into alliance_command_receipts(actor_id,command_id,fingerprint,result,created_at) values(${viewer},${receiptKey},${id},${JSON.stringify({conversationId:id,dissolved:true})}::jsonb,${now.toISOString()})`);
  return {ok:true};
 });
}
