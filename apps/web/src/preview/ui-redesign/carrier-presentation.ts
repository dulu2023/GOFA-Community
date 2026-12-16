import type {Fleet} from "@gofa/contracts";
export const carrierModelLabel=(model:string="carrierMk3")=>({carrierMk1:"MK I",carrierMk2:"MK II",carrierMk3:"MK III",carrierVoid:"VOID"}[model]??model);
export const carrierLevelLabel=(model:string|undefined,level:number)=>`${carrierModelLabel(model)} - ${level===0?"基础":`级别: ${level}`}`;
// Mk3 uses the user's temporary reference, not a claim about its original tier.
export const carrierThumbnail=(model:Fleet["carrierModel"])=>({carrierMk1:"/assets/preview-ui/carrier.png",carrierMk2:"/assets/preview-ui/information/carrier-mk2.png",carrierMk3:"/assets/preview-ui/carrier-mk3-reference.png",carrierVoid:"/assets/preview-ui/void/carrier.png"}[model]);
export function voidShipThumbnail(model:string):string|undefined{
 const name=({fighterMk2:"fighter-mk2",interceptorMk2:"interceptor-mk2",bomberMk2:"bomber-mk2",freighterMk2:"freighter-mk2"} as Record<string,string>)[model];
 return name?`/assets/preview-ui/void/${name}.png`:undefined;
}
