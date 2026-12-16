import {BookmarkWriteSchema,BookmarksSchema,RankingQuerySchema,RankingsSchema} from '@gofa/contracts';
import type {Database} from '@gofa/persistence';
import type {FastifyInstance} from 'fastify';
import {resolvePlayerId,type AuthMode} from '../auth.js';

export function registerTopbarRoutes(app:FastifyInstance,options:{db:Database;authMode:AuthMode;nodeEnv:string}){
 const db=options.db.client;
 app.get<{Querystring:{includeNotes?:string}}>('/api/bookmarks',async(request,reply)=>{
  reply.header('cache-control','no-store');
  const viewer=await resolvePlayerId(request,options);if(!viewer)return reply.code(401).send({code:'AUTH_REQUIRED',message:'需要登录'});
  const includeNotes=request.query.includeNotes==='1';
  const rows=await db`select b.planet_id as "planetId",p.name as "planetName",p.system_id as "systemId",s.name as "systemName",b.note,b.is_bookmarked as "bookmarked",b.created_at as "createdAt"
   from planet_bookmarks b join planets p on p.id=b.planet_id join systems s on s.id=p.system_id
   where b.player_id=${viewer} and (${includeNotes} or b.is_bookmarked) order by b.created_at desc,b.planet_id`;
  return BookmarksSchema.parse({bookmarks:rows.map(row=>({...row,createdAt:new Date(row.createdAt).toISOString()}))});
 });
 app.post('/api/bookmarks',async(request,reply)=>{
  reply.header('cache-control','no-store');
  const viewer=await resolvePlayerId(request,options);if(!viewer)return reply.code(401).send({code:'AUTH_REQUIRED',message:'需要登录'});
  const parsed=BookmarkWriteSchema.safeParse(request.body);if(!parsed.success)return reply.code(400).send({code:'INVALID_INPUT',message:'请检查星球与备注（最多120个字符）'});
  const {planetId,note,bookmarked}=parsed.data;
  const nextBookmarked=bookmarked??(note===undefined?true:undefined);
  const rows=await db`insert into planet_bookmarks (player_id,planet_id,note,is_bookmarked)
   select ${viewer},id,${note??''},${nextBookmarked??false} from planets where id=${planetId}
   on conflict (player_id,planet_id) do update set
    note=case when ${note!==undefined} then excluded.note else planet_bookmarks.note end,
    is_bookmarked=case when ${nextBookmarked!==undefined} then excluded.is_bookmarked else planet_bookmarks.is_bookmarked end
   returning planet_id`;
  if(!rows.length)return reply.code(404).send({code:'PLANET_NOT_FOUND',message:'星球不存在'});
  return {ok:true};
 });
 app.delete<{Params:{planetId:string}}>('/api/bookmarks/:planetId',async(request,reply)=>{
  reply.header('cache-control','no-store');
  const viewer=await resolvePlayerId(request,options);if(!viewer)return reply.code(401).send({code:'AUTH_REQUIRED',message:'需要登录'});
  await db`update planet_bookmarks set is_bookmarked=false where player_id=${viewer} and planet_id=${request.params.planetId}`;
  return {ok:true};
 });
 app.get('/api/rankings',async(request,reply)=>{
  reply.header('cache-control','no-store');
  const viewer=await resolvePlayerId(request,options);if(!viewer)return reply.code(401).send({code:'AUTH_REQUIRED',message:'需要登录'});
  const parsed=RankingQuerySchema.safeParse(request.query);if(!parsed.success)return reply.code(400).send({code:'INVALID_INPUT',message:'无效的榜单或页码'});
  const {category,limit,offset}=parsed.data;
  // A single SELECT keeps page, total and self in the same MVCC snapshot.
  // No inventories, XP, hidden forces, season initialization or settlement.
  const [result]=await db`with counts as (
    select owner_id,count(*)::int as planets,count(*) filter(where planet_type='citadel')::int as citadels
    from planets where owner_id is not null group by owner_id
   ), totals as (
    select p.id,p.name,a.tag,case when ${category}='level' then p.commander_level when ${category}='citadels' then coalesce(c.citadels,0) else coalesce(c.planets,0) end as value
    from players p left join counts c on c.owner_id=p.id left join alliance_members m on m.player_id=p.id left join alliances a on a.id=m.alliance_id
    where ${category}<>'alliancePlanets' and not exists(select 1 from void_npc_players npc where npc.player_id=p.id)
    union all
    select a.id,a.name,a.tag,coalesce(sum(c.planets),0)::int as value
    from alliances a left join alliance_members m on m.alliance_id=a.id left join counts c on c.owner_id=m.player_id
    where ${category}='alliancePlanets' and not exists(select 1 from alliance_governance g where g.alliance_id=a.id and g.flag='dissolved') group by a.id,a.name,a.tag
   ), ranked as (
    select *,row_number() over(order by value desc,id asc)::int as rank from totals
   ), page as (select * from ranked order by rank limit ${limit} offset ${offset})
   select (select count(*)::int from ranked) as total,
    coalesce((select jsonb_agg(to_jsonb(page) order by rank) from page),'[]'::jsonb) as entries,
    (select to_jsonb(r) from ranked r where r.id=case when ${category}='alliancePlanets' then (select alliance_id from alliance_members where player_id=${viewer}) else ${viewer} end) as self`;
  return RankingsSchema.parse({...result,category,offset,limit});
 });
}
