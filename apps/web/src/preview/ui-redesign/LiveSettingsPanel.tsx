import {useState} from 'react';
import type {PlaytestSession} from '../../features/session/PlaytestEntry.js';
import {TopbarHeader,TopbarCircle} from './TopbarPanelChrome.js';
import {Circle} from './LegacyPanelChrome.js';
import {LegacyGlyph} from './LegacyGlyph.js';
import {readDeviceOptions,saveDeviceOptions,type DeviceOptions} from './device-options.js';

type SettingsPage='account'|'options'|'support'|'credits'|'logout'|null;
export function LiveSettingsPanel({session,onCommander,onCredits,onLogout,onClose}:{session:PlaytestSession;onCommander():void;onCredits():void;onLogout():Promise<void>;onClose():void}){
 const [page,setPage]=useState<SettingsPage>(null),[options,setOptions]=useState(readDeviceOptions),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const updateOption=(key:keyof DeviceOptions,checked:boolean)=>{
  const next={...options,[key]:checked};
  try{saveDeviceOptions(next);setOptions(next);setError('');}
  catch{setError('浏览器不允许保存设置，本次修改未保存。');}
 };
 const show=(value:SettingsPage)=>{setError('');setPage(value);};
 const external=[['重播序幕短片','intro'],['前往 Game Center','gamecenter'],['访问论坛','forum'],['邀请好友','invite'],['支持','support'],['连接至 Facebook','facebook'],['制作人员','credits'],['追随联盟','twitter']] as const;
 return <section className="legacy-panel-content topbar-original settings-original" role="dialog" aria-label="游戏设置">
  <TopbarHeader title="游戏设置" glyph="settings" onClose={onClose} extra={<button className="settings-credits" aria-label="设置内信用点兑换码" onClick={onCredits}><img src="/assets/preview-ui/commander/credit-mark.svg" alt=""/>{(session.player.credits??0).toLocaleString('en-US')}</button>}/>
  <div className="settings-main"><img className="settings-art" src="/assets/preview-ui/topbar/settings-art.webp" alt="Galaxy on Fire Alliances"/>
   <div className="settings-center"><button onClick={()=>show('account')}>你的账户</button><button onClick={()=>show('options')}>选项</button></div>
   <div className="settings-side-actions">{external.map(([label,key])=>{
    const available=key==='support'||key==='credits';
    return <div key={key} className={`settings-side-action settings-side-action--${key}`} title={!available?(key==='intro'?'视频未接入':'原作服务已停用'):undefined}><TopbarCircle label={label} art={`settings-${key}`} disabled={!available} onClick={()=>show(key==='support'?'support':'credits')}/><span>{label}</span></div>;
   })}</div>
  </div>
  {page&&<div className="topbar-dialog-shade"><section className="topbar-small-dialog" role="dialog" aria-label={page==='account'?'你的账户':page==='options'?'选项':page==='logout'?'退出账户':page==='support'?'支持':'制作人员'}>
   <div className="settings-dialog-title"><h3>{page==='account'?'你的账户':page==='options'?'选项':page==='logout'?'退出账户':page==='support'?'支持':'制作人员'}</h3><Circle label="关闭设置子页" disabled={busy} onClick={()=>show(null)}><LegacyGlyph kind="close" size={23}/></Circle></div>
   {page==='account'?<><dl className="settings-account"><dt>指挥官</dt><dd>{session.player.name}</dd><dt>账户</dt><dd>{session.player.id}</dd><dt>密码保护</dt><dd>{session.passwordConfigured===false?'待设置':'已设置'}</dd></dl><div className="topbar-dialog-actions"><button className="topbar-text-button" onClick={onCommander}>指挥官资料</button><button className="topbar-text-button" onClick={()=>show('logout')}>退出 / 切换账户</button></div><p className="settings-hint">退出不会删除星球、舰队或游戏进度。请先保管好登录密码与恢复码。</p></>:null}
   {page==='options'?<>{
    ([
      ['reducedMotion','减少界面动画'],
    ] as const).map(([key,label])=><label className="settings-option" key={key}>
      <span>{label}</span><input type="checkbox" checked={options[key]} onChange={event=>updateOption(key,event.target.checked)}/>
    </label>)
   }<div className="settings-option"><span>全屏显示</span><button className="topbar-text-button" disabled={!document.fullscreenEnabled} onClick={async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await document.documentElement.requestFullscreen();}catch{setError('当前浏览器无法切换全屏。');}}}>切换</button></div><p className="settings-hint">选项仅保存在此设备。</p></>:null}
   {page==='support'?<><p>遇到问题时，请向试玩维护者提供发生时间、星球或舰队名称、操作步骤和截图。</p><p>不要发送密码、恢复码或浏览器 Cookie。原作在线支持服务已经停用。</p></>:null}
   {page==='credits'?<><p>原作：Galaxy on Fire™ — Alliances / FISHLABS。</p><p>非官方社区版。图形由本项目生成，数据属于当前独立服务器。</p></>:null}
   {page==='logout'?<><p>确认退出当前账户？游戏进度会保留。</p><div className="topbar-dialog-actions"><button className="topbar-text-button" disabled={busy} onClick={()=>show('account')}>取消</button><button className="topbar-text-button" disabled={busy} onClick={async()=>{if(busy)return;setBusy(true);setError('');try{await onLogout();}catch(cause){setError(cause instanceof Error?cause.message:'退出失败');}finally{setBusy(false);}}}>{busy?'正在退出…':'确认退出'}</button></div></>:null}
   {error&&<p role="alert">{error}</p>}
  </section></div>}
 </section>;
}
