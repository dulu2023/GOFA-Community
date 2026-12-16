import {useEffect,useRef,useState,type PointerEvent} from "react";
import {DEFAULT_SYSTEM_CAMERA,dragSystemCamera,focusSystemCamera,orbitFor,type SystemCamera} from "./system-camera.js";
import {useMapTouchGesture} from './useMapTouchGesture.js';

export function useSystemCamera(focusedId:string|null,ids:readonly string[],blocked=false) {
 const stage=useRef<HTMLDivElement>(null);
 const [viewport,setViewport]=useState({width:1000,height:640});
 const [camera,setCamera]=useState<SystemCamera>({...DEFAULT_SYSTEM_CAMERA});
 const current=useRef(camera);
 const frame=useRef<number|null>(null);
 const returning=useRef(false);
 const drag=useRef<{id:number;x:number;y:number;startX:number;startY:number;hemisphere:number;moved:boolean}|null>(null);
 const suppressClick=useRef(false);
 const [dragging,setDragging]=useState(false);
 const cancel=()=>{if(frame.current!==null)cancelAnimationFrame(frame.current);frame.current=null;returning.current=false;};
 const update=(next:SystemCamera)=>{current.current=next;setCamera(next);};
 const zoom=(factor:number)=>{
  const start=returning.current?{...current.current,distance:DEFAULT_SYSTEM_CAMERA.distance,offsetY:0}:current.current;
  cancel();update({...start,distance:Math.max(1.7,Math.min(8,start.distance/factor))});
 };
 const touchHemisphere=useRef(1);
 useMapTouchGesture(stage,{
  disabled:Boolean(focusedId)||blocked,
  ignoreSelector:'.legacy-planet-actions,.legacy-focused-identity',
  onStart:point=>{
   if(!returning.current)cancel();drag.current=null;suppressClick.current=false;
   const rect=stage.current!.getBoundingClientRect();
   touchHemisphere.current=point.y<rect.top+rect.height/2?-1:1;
  },
  onPan:(dx,dy,point)=>{
   const rect=stage.current!.getBoundingClientRect(),y=point.y-rect.top-rect.height/2;
   if(Math.abs(y)>24)touchHemisphere.current=y<0?-1:1;
   suppressClick.current=true;setDragging(true);
   update(dragSystemCamera(current.current,dx,dy,touchHemisphere.current));
  },
  onPinch:factor=>{
   suppressClick.current=true;setDragging(true);
   zoom(factor);
  },
  onEnd:cancelled=>{setDragging(false);if(cancelled)suppressClick.current=false;}
 });
 useEffect(()=>{
  const node=stage.current;if(!node)return;
  const wheel=(event:WheelEvent)=>{
   if(focusedId||blocked||(event.target as Element).closest('.legacy-planet-actions,.legacy-focused-identity'))return;
   event.preventDefault();
   const pixels=event.deltaY*(event.deltaMode===1?16:event.deltaMode===2?viewport.height:1);
   zoom(Math.exp(-Math.max(-1000,Math.min(1000,pixels))*.001));
  };
  node.addEventListener('wheel',wheel,{passive:false});
  return()=>node.removeEventListener('wheel',wheel);
 },[focusedId,blocked,viewport.height]);
 useEffect(()=>{
  const node=stage.current;if(!node)return;
  const resize=()=>{const rect=node.getBoundingClientRect();if(rect.width&&rect.height)setViewport({width:rect.width,height:rect.height});};
  const observer=new ResizeObserver(resize);observer.observe(node);resize();return()=>observer.disconnect();
 },[]);
 const focusedIndex=ids.indexOf(focusedId??"");
 useEffect(()=>{
  cancel();
  const start={...current.current,offsetY:current.current.offsetY??0};
  const target=focusedIndex<0?{...start,distance:DEFAULT_SYSTEM_CAMERA.distance,offsetY:0}:focusSystemCamera(start,orbitFor(focusedIndex,ids.length),viewport);
  if(globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches){update(target);return;}
  returning.current=focusedIndex<0;
  const began=performance.now();
  const animate=(now:number)=>{
   const progress=Math.min(1,(now-began)/560),t=1-(1-progress)**3;
   update({yaw:focusedIndex<0?current.current.yaw:start.yaw+(target.yaw-start.yaw)*t,pitch:focusedIndex<0?current.current.pitch:start.pitch+(target.pitch-start.pitch)*t,distance:start.distance+(target.distance-start.distance)*t,offsetY:start.offsetY+(target.offsetY-start.offsetY)*t});
   frame.current=progress<1?requestAnimationFrame(animate):null;
   if(progress===1)returning.current=false;
  };
  frame.current=requestAnimationFrame(animate);
  return cancel;
 },[focusedId,focusedIndex,ids.length,viewport.width,viewport.height]);
 const onPointerDown=(event:PointerEvent<HTMLDivElement>)=>{
  if(event.pointerType==='touch')return;
  suppressClick.current=false;
  if(focusedId||blocked||event.button!==0||(drag.current&&drag.current.id!==event.pointerId)||(event.target as Element).closest(".legacy-planet-actions,.legacy-focused-identity"))return;
  if(!returning.current)cancel();suppressClick.current=false;
  const rect=event.currentTarget.getBoundingClientRect();
  drag.current={id:event.pointerId,x:event.clientX,y:event.clientY,startX:event.clientX,startY:event.clientY,hemisphere:event.clientY<rect.top+rect.height/2?-1:1,moved:false};
 };
 const onPointerMove=(event:PointerEvent<HTMLDivElement>)=>{
  if(event.pointerType==='touch')return;
  if(focusedId||blocked){drag.current=null;setDragging(false);return;}
  const gesture=drag.current;if(!gesture||gesture.id!==event.pointerId)return;
  if(event.pointerType!=="pen"&&event.buttons===0){drag.current=null;setDragging(false);return;}
  if(!gesture.moved&&Math.hypot(event.clientX-gesture.startX,event.clientY-gesture.startY)<4)return;
  gesture.moved=true;suppressClick.current=true;setDragging(true);
  event.currentTarget.setPointerCapture?.(event.pointerId);
  const rect=event.currentTarget.getBoundingClientRect(),y=event.clientY-rect.top-rect.height/2;
  if(Math.abs(y)>24)gesture.hemisphere=y<0?-1:1;
  update(dragSystemCamera(current.current,event.clientX-gesture.x,event.clientY-gesture.y,gesture.hemisphere));
  gesture.x=event.clientX;gesture.y=event.clientY;
 };
 const stop=(event:PointerEvent<HTMLDivElement>)=>{if(drag.current?.id!==event.pointerId)return;drag.current=null;setDragging(false);};
 return {stage,camera,viewport,dragging,handlers:{onPointerDown,onPointerMove,onPointerUp:stop,onPointerCancel:(event:PointerEvent<HTMLDivElement>)=>{stop(event);suppressClick.current=false;},onLostPointerCapture:(event:PointerEvent<HTMLDivElement>)=>{
  // Touch implicitly captures the pressed child. Its loss bubbles while
  // capture transfers to this stage; only this stage's own loss ends a drag.
  if(event.target===event.currentTarget)stop(event);
 },onClickCapture:(event:React.MouseEvent<HTMLDivElement>)=>{if(suppressClick.current&&event.detail!==0){suppressClick.current=false;event.preventDefault();event.stopPropagation();}}}};
}
