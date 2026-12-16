import {useState} from 'react';
import type {usePlanetBookmarks} from './usePlanetBookmarks.js';
import {Circle} from './LegacyPanelChrome.js';
import {TopbarHeader,TopbarStatus,TopbarCircle} from './TopbarPanelChrome.js';
import type {usePlanetMarkers} from './usePlanetMarkers.js';
import {PlanetOrderGlyph} from './PlanetOrderGlyph.js';

export function LiveBookmarkPanel({bookmarks,markers,viewerName,onPlanet,onClose}:{bookmarks:ReturnType<typeof usePlanetBookmarks>;markers?:ReturnType<typeof usePlanetMarkers>;viewerName:string;onPlanet(id:string):void;onClose():void}){
 const [showAlliance,setShowAlliance]=useState(true);
 const [showPrivate,setShowPrivate]=useState(true),[editing,setEditing]=useState<string|null>(null),[note,setNote]=useState('');
 const privateRows=bookmarks.rows.filter(row=>row.bookmarked);
 return <section className="legacy-panel-content topbar-original bookmarks-original" role="dialog" aria-label="标记">
  <TopbarHeader title="标记" glyph="bookmark" onClose={onClose}/>
  <div className="bookmark-filters">
   {([['call','呼叫'],['alliance','联盟'],['private','非公开']] as const).map(([kind,label])=><label key={kind} title={kind==='private'?'只对自己可见':kind==='alliance'?'全联盟的进攻和防守标记':'规则待确认，暂未开放'}><img src={`/assets/preview-ui/topbar/mark-${kind}.png`} alt=""/>{label}<input aria-label={label} type="checkbox" checked={kind==='private'?showPrivate:kind==='alliance'&&!!markers&&showAlliance} disabled={kind==='call'||kind==='alliance'&&!markers} onChange={event=>kind==='private'?setShowPrivate(event.target.checked):setShowAlliance(event.target.checked)}/></label>)}
  </div>
  <div className="bookmark-columns"><span>星球类型</span><span>标记所有者</span><span>星球</span></div>
  <TopbarStatus loading={bookmarks.loading&&!bookmarks.rows.length} error={bookmarks.error} onRetry={()=>void bookmarks.refresh()}/>
  <div className="topbar-page-scroll" aria-label="标记列表">
   {markers?.error?<p role="alert">{markers.error}</p>:null}
   {showAlliance&&markers?.marks.map(row=><div key={`alliance:${row.planetId}`} className="bookmark-row"><span className="bookmark-kind"><PlanetOrderGlyph kind={row.kind}/>{row.kind==='attack'?'进攻':'防守'}</span><span className="bookmark-owner">{row.creator}</span><span className="bookmark-planet-name">{row.planetName}</span><Circle label={`移除联盟 ${row.planetName} 标记`} disabled={!markers.canManage||markers.pending} onClick={()=>void markers.write(row.planetId,null)} className="topbar-remove"><img src="/assets/preview-ui/alliance/delete-face.png" alt=""/></Circle><TopbarCircle label={`前往 ${row.planetName}`} art="planet" onClick={()=>onPlanet(row.planetId)}/></div>)}
   {showPrivate&&privateRows.map(row=><div key={row.planetId} className="bookmark-row">
    <span className="bookmark-kind"><img src="/assets/preview-ui/topbar/mark-private.png" alt=""/>非公开</span>
    <button className="bookmark-owner" onClick={()=>{setEditing(row.planetId);setNote(row.note);}} aria-label={`编辑 ${row.planetName} 标记`}><span>{viewerName}</span>{row.note&&<small>{row.note}</small>}</button>
    <span className="bookmark-planet-name">{row.planetName}</span>
    <Circle label={`移除 ${row.planetName} 标记`} disabled={bookmarks.pending} onClick={()=>void bookmarks.setBookmarked(row.planetId,false)} className="topbar-remove"><img src="/assets/preview-ui/alliance/delete-face.png" alt=""/></Circle>
    <TopbarCircle label={`前往 ${row.planetName}`} art="planet" onClick={()=>onPlanet(row.planetId)}/>
   </div>)}
   {!bookmarks.loading&&!bookmarks.error&&(!showPrivate||!privateRows.length)&&(!showAlliance||!markers?.marks.length)&&<p className="topbar-page-status">没有符合筛选的标记。可以从星球操作面板添加。</p>}
  </div>
  {editing&&<div className="topbar-dialog-shade"><form className="topbar-small-dialog" aria-label="编辑标记" onSubmit={async event=>{event.preventDefault();if(Array.from(note.trim()).length>120)return;if(await bookmarks.writeNote(editing,note))setEditing(null);}}><h3>标记备注</h3><label>非公开备注<textarea aria-label="标记备注" value={note} onChange={event=>setNote(event.target.value)}/></label><p>{Array.from(note.trim()).length} / 120</p><div className="topbar-dialog-actions"><button type="button" className="topbar-text-button" onClick={()=>setEditing(null)}>取消</button><button className="topbar-text-button" disabled={bookmarks.pending||Array.from(note.trim()).length>120}>保存</button></div>{bookmarks.error&&<p role="alert">{bookmarks.error}</p>}</form></div>}
 </section>;
}
