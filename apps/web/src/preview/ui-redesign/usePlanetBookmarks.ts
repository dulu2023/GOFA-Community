import {useCallback,useEffect,useRef,useState} from 'react';
import {BookmarksSchema,type Bookmark} from '@gofa/contracts';
import type {ApiClient} from '../../api/client.js';

export function usePlanetBookmarks(client:ApiClient,enabled:boolean){
 const [rows,setRows]=useState<Bookmark[]>([]),[loading,setLoading]=useState(false),[error,setError]=useState(''),[pending,setPending]=useState(false);
 const generation=useRef(0),busy=useRef(false);
 const refresh=useCallback(async()=>{
  const current=++generation.current;setLoading(true);setError('');
  try{const data=BookmarksSchema.parse(await client.query('/api/bookmarks?includeNotes=1'));if(generation.current===current)setRows(data.bookmarks);}
  catch(cause){if(generation.current===current)setError(cause instanceof Error?cause.message:'标记读取失败');}
  finally{if(generation.current===current)setLoading(false);}
 },[client]);
 useEffect(()=>{if(enabled)void refresh();return()=>{generation.current++;};},[enabled,refresh]);
 const mutate=useCallback(async(planetId:string,body:Record<string,unknown>,remove=false)=>{
  if(busy.current)return false;
  busy.current=true;setPending(true);setError('');
  try{
   if(remove)await client.deleteCommand(`/api/bookmarks/${encodeURIComponent(planetId)}`);
   else await client.command('/api/bookmarks',{planetId,...body});
   await refresh();return true;
  }catch(cause){setError(cause instanceof Error?cause.message:'标记保存失败');return false;}
  finally{busy.current=false;setPending(false);}
 },[client,refresh]);
 const writeNote=useCallback((planetId:string,note:string)=>mutate(planetId,{note}),[mutate]);
 const setBookmarked=useCallback((planetId:string,bookmarked:boolean)=>mutate(planetId,{bookmarked},!bookmarked),[mutate]);
 return {rows,loading,error,pending,refresh,writeNote,setBookmarked};
}
