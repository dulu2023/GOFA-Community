import { VOID_LABEL_COLOR } from "./diplomacy-presentation.js";

export function playerIdentityColor(player:{npcFaction?:"void"|null;inactive?:boolean}):string|undefined{
 return player.npcFaction==="void"?VOID_LABEL_COLOR:player.inactive?"#8b959c":undefined;
}
