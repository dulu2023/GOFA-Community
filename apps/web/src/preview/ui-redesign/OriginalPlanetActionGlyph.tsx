import {LegacyGlyph} from './LegacyGlyph.js';
// White solid action cores from 9ed797f6 / b14f0cba. The enclosing thin
// circular outline belongs to the shared action-row frame.
export function OriginalPlanetActionGlyph({kind}:{kind:'info'|'view'|'transfer'|'transport'|'attack'|'spy'|'bookmark'}){
 if(kind==='view'||kind==='bookmark')return <LegacyGlyph kind={kind==='view'?'planet':'bookmark'} size={31}/>;
 return <svg width="31" height="31" viewBox="0 0 40 40" fill="currentColor" aria-hidden="true">
  {kind==='info'?<path d="M17 5h6v6h-6zm0 11h6v19h-6Z"/>:kind==='transport'?<path d="M27 4h7v31h-7V24H16v7L2 20l14-11v7h11ZM3 11h5v3H3zm0 15h5v3H3Z"/>:kind==='transfer'?<><g transform="translate(18 4)"><LegacyGlyph kind="carrier" size={27}/></g><path d="M19 15v10h-7v6L0 20 12 9v6Z"/></>:kind==='attack'?<><circle cx="20" cy="20" r="12" fill="none" stroke="currentColor" strokeWidth="3"/><circle cx="20" cy="20" r="4"/><path d="M18 0h4v12h-4zm0 28h4v12h-4zM0 18h12v4H0zm28 0h12v4H28z"/></>:<><circle cx="18" cy="21" r="7" fill="none" stroke="currentColor" strokeWidth="3"/><circle cx="18" cy="21" r="2"/><path d="m8 9 8 4-6 3Zm13 0 15-4-5 15-3-8ZM3 23l7 4-3 6Zm17 9 9-5-3 9Z"/></>}
 </svg>;
}
