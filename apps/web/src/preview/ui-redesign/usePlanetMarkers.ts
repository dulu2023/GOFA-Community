import {useCallback,useEffect,useRef,useState} from 'react';
import {PlanetMarkersSchema} from '@gofa/contracts';
import type {ApiClient} from '../../api/client.js';
export function usePlanetMarkers(client:ApiClient){
 const [data,setData]=useState<ReturnType<typeof PlanetMarkersSchema.parse>>({canManage:false,marks:[]}),[error,setError]=useState(''),[pending,setPending]=useState(false);
 const alive=useRef(true),generation=useRef(0),writing=useRef(false);
 const refresh=useCallback(async()=>{const version=++generation.current;try{const next=PlanetMarkersSchema.parse(await client.query('/api/planet-markers',{cache:'no-store'}));if(alive.current&&version===generation.current){setData(next);setError('');}}catch(e){if(alive.current&&version===generation.current){setData({canManage:false,marks:[]});setError(e instanceof Error?e.message:'联盟标记读取失败');}}},[client]);
 useEffect(()=>{alive.current=true;const wake=()=>{if(!document.hidden)void refresh();};wake();const timer=setInterval(wake,90000);window.addEventListener('focus',wake);return()=>{alive.current=false;generation.current++;clearInterval(timer);window.removeEventListener('focus',wake);};},[refresh]);
 const write=async(planetId:string,kind:'attack'|'defend'|null)=>{if(writing.current)return false;writing.current=true;setPending(true);try{await client.command('/api/planet-markers',{planetId,kind});await refresh();return true;}catch(e){if(alive.current)setError(e instanceof Error?e.message:'标记保存失败');return false;}finally{writing.current=false;if(alive.current)setPending(false);}};
 return {...data,error,pending,refresh,write};
}
