import {parseGameLink,gameLink,type GameLink} from '@gofa/contracts';
export function GameText({text}:{text:string}){
 const parts=text.split(/((?<![A-Za-z0-9_/])gofa\/(?:planet|plante|player|alliance)\/[A-Za-z0-9_%:~.-]*[A-Za-z0-9_%~-])/g);
 return <>{parts.map((part,i)=>{const link=parseGameLink(part);return link?<button key={i} type="button" className="game-inline-link" onClick={()=>window.dispatchEvent(new CustomEvent('gofa:link',{detail:link}))}>{part}</button>:part;})}</>;
}
export async function copyGameLink(kind:GameLink['kind'],id:string){
 try{await navigator.clipboard.writeText(gameLink(kind,id));window.dispatchEvent(new CustomEvent('gofa:notice',{detail:'游戏内链接已复制'}));}
 catch{window.dispatchEvent(new CustomEvent('gofa:notice',{detail:'无法访问剪贴板，请检查浏览器权限'}));}
}
