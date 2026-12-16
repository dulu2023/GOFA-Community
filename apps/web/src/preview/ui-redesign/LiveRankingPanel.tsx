import {useEffect,useRef,useState} from 'react';
import {RankingsSchema,type RankingCategory,type Rankings} from '@gofa/contracts';
import type {ApiClient} from '../../api/client.js';
import {LegacyGlyph,type LegacyGlyphKind} from './LegacyGlyph.js';
import {TopbarHeader,TopbarStatus,TopbarCircle} from './TopbarPanelChrome.js';

const categories:readonly {key:RankingCategory;name:string;column:string;glyph:LegacyGlyphKind;description:string}[]=[
 {key:'level',name:'指挥官等级',column:'等级',glyph:'rank',description:'按当前公开的指挥官等级排序；不公开总经验。同值按固定编号排序。本榜不发放奖励。'},
 {key:'planets',name:'星球数量',column:'星球',glyph:'planet',description:'当前拥有的星球数量，包括堡垒星球。'},
 {key:'citadels',name:'堡垒数量',column:'堡垒',glyph:'citadel',description:'当前拥有的堡垒星球数量。'},
 {key:'alliancePlanets',name:'联盟规模',column:'星球',glyph:'social',description:'当前联盟所有成员拥有的星球总数，包括堡垒星球。'}
];
export function LiveRankingPanel({client,onPlayer,onAlliance,onClose}:{client:ApiClient;onPlayer(id:string):void;onAlliance(id:string):void;onClose():void}){
 const [index,setIndex]=useState(0),[offset,setOffset]=useState(0),[data,setData]=useState<Rankings|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true),[retry,setRetry]=useState(0),[info,setInfo]=useState(false);
 const scroll=useRef<HTMLDivElement>(null),focusSelf=useRef(false),category=categories[index]!;
 const path=`/api/rankings?category=${category.key}&limit=50&offset=${offset}`;
 useEffect(()=>{
  let active=true;setLoading(true);setError('');setData(null);if(scroll.current)scroll.current.scrollTop=0;
  client.query(path).then(result=>{if(active)setData(RankingsSchema.parse(result));}).catch(cause=>{if(active)setError(cause instanceof Error?cause.message:'排行榜读取失败');}).finally(()=>{if(active)setLoading(false);});
  return()=>{active=false;};
 },[client,path,retry]);
 useEffect(()=>{if(data&&focusSelf.current){focusSelf.current=false;const target=Array.from(scroll.current?.querySelectorAll<HTMLElement>('[data-ranking-id]')??[]).find(element=>element.dataset.rankingId===data.self?.id);target?.scrollIntoView({block:'center'});}},[data]);
 const open=(id:string)=>category.key==='alliancePlanets'?onAlliance(id):onPlayer(id);
 const row=(entry:Rankings['entries'][number],self=false)=><div key={entry.id} className={`ranking-row${self?' ranking-row--self':''}`}>
  <span className="ranking-position">{entry.rank}</span><span className="ranking-name">{!self&&entry.rank<=3?<img className="ranking-medal" src={`/assets/preview-ui/topbar/medal-${['gold','silver','bronze'][entry.rank-1]}.png`} alt={['第一名','第二名','第三名'][entry.rank-1]}/>:<span className="ranking-medal" aria-hidden="true"/>}<span>{entry.name}{entry.tag&&category.key!=='alliancePlanets'?<small> [{entry.tag}]</small>:null}</span></span><span className="ranking-value">{entry.value.toLocaleString('en-US')}</span><TopbarCircle label={self?'定位我的排名':`查看 ${entry.name}`} art={self?'down':'arrow'} onClick={()=>{if(self){const targetOffset=Math.floor((entry.rank-1)/50)*50;if(targetOffset===offset){Array.from(scroll.current?.querySelectorAll<HTMLElement>('[data-ranking-id]')??[]).find(element=>element.dataset.rankingId===entry.id)?.scrollIntoView({block:'center'});}else{focusSelf.current=true;setOffset(targetOffset);}}else open(entry.id);}}/>
 </div>;
 return <section className="legacy-panel-content topbar-original rankings-original" role="dialog" aria-label="排行榜">
  <TopbarHeader title="排行榜" glyph="alliance" onClose={onClose}/>
  <div className="ranking-columns"><span>等级</span><span>{category.key==='alliancePlanets'?'联盟':'玩家'}</span><span>{category.column}</span></div>
  {data?.self?row(data.self,true):!loading&&!error?<p className="ranking-self-empty">{category.key==='alliancePlanets'?'尚未加入联盟':'暂无排名'}</p>:null}
  <TopbarStatus loading={loading} error={error} onRetry={()=>setRetry(value=>value+1)}/>
  <div className="topbar-page-scroll ranking-scroll" ref={scroll} aria-label="排行列表">
   {data?.entries.map(entry=><div key={entry.id} data-ranking-id={entry.id}>{row(entry)}</div>)}
   {!loading&&!error&&data&&!data.entries.length?<p className="topbar-page-status">暂无排名</p>:null}
  </div>
  {data&&data.total>50?<div className="ranking-pagination"><button className="topbar-text-button" disabled={offset===0||loading} onClick={()=>setOffset(Math.max(0,offset-50))}>上一页</button><span>{offset+1}–{Math.min(offset+50,data.total)} / {data.total}</span><button className="topbar-text-button" disabled={offset+50>=data.total||loading} onClick={()=>setOffset(offset+50)}>下一页</button></div>:null}
  <footer className="ranking-footer"><TopbarCircle label="上一个榜单" art="back" onClick={()=>{setIndex((index+categories.length-1)%categories.length);setOffset(0);}}/><div className="ranking-category"><LegacyGlyph kind={category.glyph} size={32}/><span>{category.name}</span><div className="ranking-dots">{categories.map((item,i)=><button key={item.key} aria-label={`${item.name}榜`} aria-pressed={i===index} onClick={()=>{setIndex(i);setOffset(0);}}/>)}</div></div><TopbarCircle label="下一个榜单" art="arrow" onClick={()=>{setIndex((index+1)%categories.length);setOffset(0);}}/><TopbarCircle label="榜单说明" art="info" onClick={()=>setInfo(true)}/></footer>
  {info&&<div className="topbar-dialog-shade"><div className="topbar-small-dialog" role="dialog" aria-label="榜单说明"><h3>{category.name}</h3><p>{category.description}</p><p>本期只开放可核实的统计榜，原作综合分数、联盟对抗计分尚待核对。</p><button className="topbar-text-button" onClick={()=>setInfo(false)}>关闭说明</button></div></div>}
 </section>;
}
