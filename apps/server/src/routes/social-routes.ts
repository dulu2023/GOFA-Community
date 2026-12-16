import type {FastifyInstance} from 'fastify';
import {AllianceError,type Database,listPlayerMail,readPlayerMail,deletePlayerMail,deletePlayerMails,sendPlayerMail,readGlobalChat,sendGlobalChat,markGlobalChatRead,readSocialAttention,readPlanetMarkers,writePlanetMarker,readAllianceChat,sendAllianceChat,markAllianceChatRead} from '@gofa/persistence';
import {resolvePlayerId,type AuthMode} from '../auth.js';
export function registerSocialRoutes(app:FastifyInstance,options:{db:Database;authMode:AuthMode;nodeEnv:string;now:()=>Date}){
 const route=(method:'GET'|'POST'|'DELETE',url:string,action:(viewer:string,body:unknown,params:Record<string,string>,query:Record<string,string>)=>Promise<unknown>)=>app.route({method,url,handler:async(request,reply)=>{
  reply.header('Cache-Control','no-store');const viewer=await resolvePlayerId(request,options);if(!viewer)return reply.code(401).send({code:'AUTH_REQUIRED',message:'需要登录'});
  try{return await action(viewer,request.body,request.params as Record<string,string>,request.query as Record<string,string>);}catch(e){if(e instanceof AllianceError)return reply.code(e.statusCode).send({code:e.code,message:e.message});throw e;}
 }});
 route('GET','/api/player-mails',(viewer,_body,_p,q)=>listPlayerMail(options.db,viewer,q.before));
 route('POST','/api/player-mails',(viewer,body)=>sendPlayerMail(options.db,viewer,body,options.now()));
 route('GET','/api/player-mails/:id',(viewer,_body,p)=>readPlayerMail(options.db,viewer,p.id!,options.now()));
 route('DELETE','/api/player-mails/:id',(viewer,_body,p)=>deletePlayerMail(options.db,viewer,p.id!,options.now()));
 route('POST','/api/player-mails/delete',(viewer,body)=>{
  const ids=(body as {ids?:unknown})?.ids;
  if(!Array.isArray(ids)||ids.length>1000||!ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=200))throw new AllianceError('INVALID_INPUT','无效的邮件编号',400);
  return deletePlayerMails(options.db,viewer,ids as string[],options.now());
 });
 route('GET','/api/global-chat',viewer=>readGlobalChat(options.db,viewer));
 route('POST','/api/global-chat',(viewer,body)=>sendGlobalChat(options.db,viewer,body,options.now()));
 route('POST','/api/global-chat/read',(viewer,body)=>markGlobalChatRead(options.db,viewer,Number((body as {sequence?:unknown})?.sequence)));
 route('GET','/api/alliance-chat',(viewer,_b,_p,q)=>readAllianceChat(options.db,viewer,q.allianceId));
 route('POST','/api/alliance-chat',(viewer,body)=>sendAllianceChat(options.db,viewer,body,options.now()));
 route('POST','/api/alliance-chat/read',(viewer,body)=>markAllianceChatRead(options.db,viewer,Number((body as {sequence?:unknown})?.sequence),(body as {allianceId?:unknown})?.allianceId));
 route('GET','/api/social-attention',viewer=>readSocialAttention(options.db,viewer));
 route('GET','/api/planet-markers',viewer=>readPlanetMarkers(options.db,viewer));
 route('POST','/api/planet-markers',(viewer,body)=>writePlanetMarker(options.db,viewer,body,options.now()));
}
