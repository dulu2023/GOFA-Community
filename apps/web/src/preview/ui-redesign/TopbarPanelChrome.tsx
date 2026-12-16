import type {ReactNode} from 'react';
import {LegacyGlyph,type LegacyGlyphKind} from './LegacyGlyph.js';
import {Circle} from './LegacyPanelChrome.js';
import './topbar-pages.css';

export function TopbarHeader({title,glyph,onClose,extra}:{title:string;glyph:LegacyGlyphKind;onClose():void;extra?:ReactNode}){
 return <header className="legacy-panel-title topbar-page-header"><span className="legacy-title-icon"><LegacyGlyph kind={glyph} size={38}/></span><div className="legacy-title-copy"><h2>{title}</h2></div>{extra}<TopbarCircle label="关闭面板" art="close" onClick={onClose}/></header>;
}
export function TopbarCircle({label,art,onClick,disabled=false,className=''}:{label:string;art:string;onClick():void;disabled?:boolean;className?:string}){
 return <Circle label={label} onClick={onClick} disabled={disabled} className={`topbar-image-control ${className}`}><img src={`/assets/preview-ui/topbar/${art}-control.png`} alt=""/></Circle>;
}
export function TopbarStatus({error,loading,onRetry}:{error:string;loading?:boolean;onRetry():void}){
 if(error)return <div className="topbar-page-status" role="alert">{error}<button className="topbar-text-button" onClick={onRetry}>重试</button></div>;
 return loading?<p className="topbar-page-status" role="status">正在读取资料…</p>:null;
}
