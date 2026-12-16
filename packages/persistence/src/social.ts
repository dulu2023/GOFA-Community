import {randomUUID,createHash} from 'node:crypto';
import {sql} from 'drizzle-orm';
import {determineOwnerAffiliation} from '@gofa/domain';
import {MailSendSchema,MailListSchema,MailSchema,GlobalChatSendSchema,GlobalChatSchema,PlanetMarkersSchema,SharedMarkWriteSchema,parseGameLink,AllianceChatSendSchema,AllianceChatSchema} from '@gofa/contracts';
import type {Database} from './db.js';
import {AllianceError} from './alliance-management.js';
import {lockAllianceGovernanceShared} from './alliance-lock.js';
const fail=(code:string,message:string,status=400):never=>{throw new AllianceError(code,message,status);};
const mailFields=(viewer:string)=>sql`m.id,m.sender_id as "senderId",case when m.command_id like 'server:%' then '服务器' else s.name end as sender,m.recipient_id as "recipientId",r.name as recipient,m.title,m.created_at::text as "createdAt",(m.recipient_id=${viewer} and m.read_at is null) as unread,(m.sender_id=${viewer} and m.command_id not like 'server:%') as outgoing,(m.command_id like 'server:%') as system`;
const mailAccess=(viewer:string)=>sql`((m.sender_id=${viewer} and m.sender_deleted_at is null) or (m.recipient_id=${viewer} and m.recipient_deleted_at is null))`;
export async function listPlayerMail(db:Database,viewer:string,before?:string){if(before!==undefined&&(typeof before!=='string'||before.length>160))fail('INVALID_INPUT','无效的邮件页码');const rows=await db.orm.execute(sql`select ${mailFields(viewer)} from player_mail m join players s on s.id=m.sender_id join players r on r.id=m.recipient_id where ${mailAccess(viewer)} ${before?sql`and (m.created_at,m.id)<(select created_at,id from player_mail where id=${before} and (sender_id=${viewer} or recipient_id=${viewer}))`:sql``} order by m.created_at desc,m.id desc limit 201`);const more=rows.length>200;const messages=rows.slice(0,200);return MailListSchema.parse({messages,nextCursor:more?messages.at(-1)?.id:null});}
export async function readPlayerMail(db:Database,viewer:string,id:string,now:Date){return db.orm.transaction(async tx=>{
 const [row]=await tx.execute(sql`select ${mailFields(viewer)},m.body from player_mail m join players s on s.id=m.sender_id join players r on r.id=m.recipient_id where m.id=${id} and ${mailAccess(viewer)}`);
 if(!row)fail('MAIL_NOT_FOUND','邮件不存在',404);
 await tx.execute(sql`update player_mail set read_at=coalesce(read_at,${now.toISOString()}::timestamptz) where id=${id} and recipient_id=${viewer}`);
 return MailSchema.parse({...row,unread:false});
});}
export async function deletePlayerMail(db:Database,viewer:string,id:string,now:Date){await db.orm.execute(sql`update player_mail set sender_deleted_at=case when sender_id=${viewer} then ${now.toISOString()}::timestamptz else sender_deleted_at end,recipient_deleted_at=case when recipient_id=${viewer} then ${now.toISOString()}::timestamptz else recipient_deleted_at end where id=${id} and (sender_id=${viewer} or recipient_id=${viewer})`);return {ok:true};}
/** Remove a bounded batch of this player's mail copies in one statement. */
export async function deletePlayerMails(db:Database,viewer:string,ids:string[],now:Date){
 const unique=[...new Set(ids)];
 if(!unique.length)return {deleted:0};
 const rows=await db.orm.execute(sql`update player_mail set sender_deleted_at=case when sender_id=${viewer} then ${now.toISOString()}::timestamptz else sender_deleted_at end,recipient_deleted_at=case when recipient_id=${viewer} then ${now.toISOString()}::timestamptz else recipient_deleted_at end where id in (${sql.join(unique.map(id=>sql`${id}`),sql`,`)}) and (sender_id=${viewer} or recipient_id=${viewer}) returning id`);
 return {deleted:rows.length};
}
export async function sendPlayerMail(db:Database,viewer:string,raw:unknown,now:Date){const parsed=MailSendSchema.safeParse(raw);if(!parsed.success)fail('INVALID_INPUT','请填写收件人、主题和正文');const c=parsed.data!;const fingerprint=createHash('sha256').update(JSON.stringify([c.to,c.title,c.body])).digest('hex');return db.orm.transaction(async tx=>{
 await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`player-mail:${viewer}`},0))`);
 const [receipt]=await tx.execute(sql`select id,fingerprint from player_mail where sender_id=${viewer} and command_id=${c.commandId}`);
 if(receipt){if(receipt.fingerprint!==fingerprint)fail('IDEMPOTENCY_CONFLICT','发送编号已被使用',409);return {id:String(receipt.id)};}
 const link=parseGameLink(c.to);if(link&&link.kind!=='player')fail('INVALID_INPUT','收件人需要玩家链接或完整玩家名称');
 const matches=await tx.execute(link?sql`select id from players where id=${link.id}`:sql`select id from players where id=${c.to} or lower(name)=lower(${c.to}) limit 2`);
 if(matches.length!==1)fail('PLAYER_NOT_FOUND',matches.length?'名称重复，请粘贴玩家链接':'未找到该玩家',404);
 const recipient=String(matches[0]!.id);if(recipient===viewer)fail('INVALID_INPUT','不能给自己发送邮件');
 const [recent]=await tx.execute(sql`select id from player_mail where sender_id=${viewer} and created_at>${new Date(now.getTime()-3000).toISOString()}::timestamptz limit 1`);if(recent)fail('RATE_LIMITED','发送过快，请稍后再试',429);
 const id=randomUUID();await tx.execute(sql`insert into player_mail(id,sender_id,recipient_id,title,body,created_at,command_id,fingerprint) values(${id},${viewer},${recipient},${c.title},${c.body},${now.toISOString()},${c.commandId},${fingerprint})`);return {id};
});}
export async function broadcastServerMail(db:Database,input:{eventKey:string;title:string;body:string;createdAt:Date}){
 if(!/^[a-z0-9][a-z0-9-]{2,79}$/.test(input.eventKey)||input.title.trim().length<1||input.title.length>120
   ||input.body.trim().length<1||input.body.length>5000||!Number.isFinite(input.createdAt.getTime()))fail('INVALID_INPUT','无效的服务器邮件');
 const commandId=`server:${input.eventKey}`;
 const fingerprint=createHash('sha256').update(JSON.stringify([input.eventKey,input.title,input.body])).digest('hex');
 return db.orm.transaction(async tx=>{
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${commandId},0))`);
  const recipients=await tx.execute(sql`select p.id from players p where not exists(select 1 from void_npc_players npc where npc.player_id=p.id)`);
  const conflicts=await tx.execute(sql`select id from player_mail where command_id=${commandId} and fingerprint<>${fingerprint} limit 1`);
  if(conflicts.length)fail('IDEMPOTENCY_CONFLICT','服务器邮件活动编号已被其他内容使用',409);
  const inserted=await tx.execute(sql`insert into player_mail(id,sender_id,recipient_id,title,body,created_at,command_id,fingerprint)
    select 'server-mail:'||${input.eventKey}||':'||p.id,p.id,p.id,${input.title.trim()},${input.body.trim()},${input.createdAt.toISOString()}::timestamptz,${commandId},${fingerprint}
    from players p where not exists(select 1 from void_npc_players npc where npc.player_id=p.id)
    on conflict(sender_id,command_id) do nothing returning id`);
  return {recipientCount:recipients.length,insertedCount:inserted.length};
 });
}
const chatIdentityJoins=(viewer:string)=>sql`left join alliance_members sm on sm.player_id=p.id left join alliance_members vm on vm.player_id=${viewer} left join alliance_relations r on r.from_alliance_id=vm.alliance_id and r.to_alliance_id=sm.alliance_id`;
const chatIdentityFields=sql`case when exists(select 1 from void_npc_players npc where npc.player_id=p.id) then 'void' else null end as "npcFaction",sm.alliance_id as "senderAllianceId",vm.alliance_id as "viewerAllianceId",coalesce(r.relation,'neutral') as relation`;
function projectChatIdentity(row:Record<string,unknown>,viewer:string){
 const ownerAlliance=typeof row.senderAllianceId==='string'?row.senderAllianceId:null,viewerAlliance=typeof row.viewerAllianceId==='string'?row.viewerAllianceId:null;
 const relation=ownerAlliance&&ownerAlliance===viewerAlliance?'friendly':row.relation==='friendly'?'friendly':row.relation==='hostile'?'hostile':'neutral';
 return {...row,affiliation:determineOwnerAffiliation(String(row.senderId),viewer,ownerAlliance,viewerAlliance,relation)};
}
export async function readGlobalChat(db:Database,viewer:string){const rows=await db.orm.execute(sql`select x.sequence::float8,x.sender_id as "senderId",p.name as sender,x.body,x.created_at::text as "createdAt",${chatIdentityFields} from global_chat_messages x join players p on p.id=x.sender_id ${chatIdentityJoins(viewer)} order by x.sequence desc limit 100`);rows.reverse();return GlobalChatSchema.parse({messages:rows.map(row=>projectChatIdentity(row,viewer)),lastSequence:rows.at(-1)?.sequence??0});}
export async function sendGlobalChat(db:Database,viewer:string,raw:unknown,now:Date){const parsed=GlobalChatSendSchema.safeParse(raw);if(!parsed.success)fail('INVALID_INPUT','请输入1—1000字的消息');const c=parsed.data!;return db.orm.transaction(async tx=>{
 await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('global-chat-sequence',0))`);
 const [receipt]=await tx.execute(sql`select sequence::float8,body from global_chat_messages where sender_id=${viewer} and command_id=${c.commandId}`);if(receipt){if(receipt.body!==c.body)fail('IDEMPOTENCY_CONFLICT','发送编号已被使用',409);return {sequence:Number(receipt.sequence)};}
 const [recent]=await tx.execute(sql`select sequence from global_chat_messages where sender_id=${viewer} and created_at>${new Date(now.getTime()-2000).toISOString()}::timestamptz limit 1`);if(recent)fail('RATE_LIMITED','发送过快，请稍后再试',429);
 const [created]=await tx.execute(sql`insert into global_chat_messages(sender_id,body,created_at,command_id) values(${viewer},${c.body},${now.toISOString()},${c.commandId}) returning sequence::float8`);return {sequence:Number(created!.sequence)};
});}
export async function markGlobalChatRead(db:Database,viewer:string,sequence:number){if(!Number.isSafeInteger(sequence)||sequence<0)fail('INVALID_INPUT','无效的消息序号');await db.orm.execute(sql`insert into global_chat_reads(player_id,sequence) values(${viewer},least(${sequence},(select coalesce(max(sequence),0) from global_chat_messages))) on conflict(player_id) do update set sequence=greatest(global_chat_reads.sequence,excluded.sequence)`);return {ok:true};}
export async function readSocialAttention(db:Database,viewer:string){const [row]=await db.orm.execute(sql`select (select count(*)::int from player_mail where recipient_id=${viewer} and read_at is null and recipient_deleted_at is null) as "mailUnread",(select count(*)::int from global_chat_messages where sender_id<>${viewer} and sequence>coalesce((select sequence from global_chat_reads where player_id=${viewer}),0)) as "chatUnread",(select count(*)::int from alliance_channel_messages c join alliance_members m on m.alliance_id=c.alliance_id left join alliance_governance g on g.alliance_id=m.alliance_id where m.player_id=${viewer} and coalesce(g.flag,'')<>'dissolved' and c.sender_id<>${viewer} and c.sequence>coalesce((select sequence from alliance_channel_reads where alliance_id=m.alliance_id and player_id=${viewer}),0)) as "allianceChatUnread"`);return row;}
type Tx=Parameters<Parameters<Database['orm']['transaction']>[0]>[0];
// A single current-alliance channel, separate from named Information conversations.
async function allianceChannel(tx:Tx,viewer:string,expected:unknown){if(typeof expected!=='string'||!expected||expected.length>160)fail('INVALID_INPUT','缺少目标联盟');await lockAllianceGovernanceShared(tx);const member=await membership(tx,viewer);if(!member)fail('NOT_IN_ALLIANCE','加入联盟后才能使用联盟聊天',403);const id=String(member!.alliance_id);if(id!==expected)fail('ALLIANCE_CHANGED','联盟已变更，请重新打开聊天',409);return id;}
export async function readAllianceChat(db:Database,viewer:string,expected:unknown){return db.orm.transaction(async tx=>{
 const alliance=await allianceChannel(tx,viewer,expected);
 const rows=await tx.execute(sql`select m.sequence::float8,m.sender_id as "senderId",p.name as sender,m.body,m.created_at::text as "createdAt",${chatIdentityFields} from alliance_channel_messages m join players p on p.id=m.sender_id ${chatIdentityJoins(viewer)} where m.alliance_id=${alliance} order by m.sequence desc limit 100`);rows.reverse();return AllianceChatSchema.parse({allianceId:alliance,messages:rows.map(row=>projectChatIdentity(row,viewer)),lastSequence:rows.at(-1)?.sequence??0});
});}
export async function sendAllianceChat(db:Database,viewer:string,raw:unknown,now:Date){const parsed=AllianceChatSendSchema.safeParse(raw);if(!parsed.success)fail('INVALID_INPUT','请输入1—1000字的消息');const c=parsed.data!;return db.orm.transaction(async tx=>{
 const alliance=await allianceChannel(tx,viewer,c.allianceId);
 await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`alliance-channel:${alliance}`},0))`);
 const [receipt]=await tx.execute(sql`select sequence::float8,body,alliance_id from alliance_channel_messages where sender_id=${viewer} and command_id=${c.commandId}`);
 if(receipt){if(receipt.body!==c.body||receipt.alliance_id!==alliance)fail('IDEMPOTENCY_CONFLICT','发送编号已被使用',409);return {sequence:Number(receipt.sequence)};}
 const [recent]=await tx.execute(sql`select sequence from alliance_channel_messages where sender_id=${viewer} and created_at>${new Date(now.getTime()-2000).toISOString()}::timestamptz limit 1`);if(recent)fail('RATE_LIMITED','发送过快，请稍后再试',429);
 const [created]=await tx.execute(sql`insert into alliance_channel_messages(alliance_id,sender_id,body,created_at,command_id) values(${alliance},${viewer},${c.body},${now.toISOString()},${c.commandId}) returning sequence::float8`);return {sequence:Number(created!.sequence)};
});}
export async function markAllianceChatRead(db:Database,viewer:string,sequence:number,expected:unknown){if(!Number.isSafeInteger(sequence)||sequence<0)fail('INVALID_INPUT','无效的消息序号');return db.orm.transaction(async tx=>{
 const alliance=await allianceChannel(tx,viewer,expected);
 await tx.execute(sql`insert into alliance_channel_reads(alliance_id,player_id,sequence) values(${alliance},${viewer},least(${sequence},(select coalesce(max(sequence),0) from alliance_channel_messages where alliance_id=${alliance}))) on conflict(alliance_id,player_id) do update set sequence=greatest(alliance_channel_reads.sequence,excluded.sequence)`);return {ok:true};
});}
async function membership(tx:Tx,viewer:string){const [member]=await tx.execute(sql`select m.alliance_id,coalesce(o.role,'member') as role from alliance_members m left join alliance_offices o on o.player_id=m.player_id left join alliance_governance g on g.alliance_id=m.alliance_id where m.player_id=${viewer} and coalesce(g.flag,'')<>'dissolved'`);return member;}
const manager=(role:unknown)=>['officer','seniorOfficer','leader'].includes(String(role));
export async function readPlanetMarkers(db:Database,viewer:string){return db.orm.transaction(async tx=>{await lockAllianceGovernanceShared(tx);const member=await membership(tx,viewer);if(!member)return {canManage:false,marks:[]};const rows=await tx.execute(sql`select m.planet_id as "planetId",p.name as "planetName",p.system_id as "systemId",m.kind,u.name as creator from alliance_planet_marks m join planets p on p.id=m.planet_id join players u on u.id=m.creator_id where m.alliance_id=${String(member.alliance_id)}`);return PlanetMarkersSchema.parse({canManage:manager(member.role),marks:rows});});}
export async function writePlanetMarker(db:Database,viewer:string,raw:unknown,now:Date){const parsed=SharedMarkWriteSchema.safeParse(raw);if(!parsed.success)fail('INVALID_INPUT','无效的星球标记');const c=parsed.data!;return db.orm.transaction(async tx=>{await lockAllianceGovernanceShared(tx);const member=await membership(tx,viewer);if(!member||!manager(member.role))fail('FORBIDDEN','军官及以上才能设置联盟标记',403);const alliance=String(member!.alliance_id);if(c.kind===null){await tx.execute(sql`delete from alliance_planet_marks where alliance_id=${alliance} and planet_id=${c.planetId}`);}else{const [planet]=await tx.execute(sql`select id from planets where id=${c.planetId}`);if(!planet)fail('PLANET_NOT_FOUND','星球不存在',404);await tx.execute(sql`insert into alliance_planet_marks(alliance_id,planet_id,kind,creator_id,created_at) values(${alliance},${c.planetId},${c.kind},${viewer},${now.toISOString()}) on conflict(alliance_id,planet_id) do update set kind=excluded.kind,creator_id=excluded.creator_id,created_at=excluded.created_at`);}return {ok:true};});}
