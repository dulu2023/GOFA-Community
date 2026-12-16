import './original-loadout.css';

/** The same orange rail and circular controls used by carrier loadout. */
export function OriginalQuantityControl({value,max,onChange,label,disabled=false}:{value:number;max:number;onChange(value:number):void;label:string;disabled?:boolean}) {
 const limit=Math.max(1,max),locked=disabled||max<1;
 const update=(next:number)=>{if(!locked)onChange(Math.max(1,Math.min(limit,Math.floor(next)||1)));};
 const fill=Math.max(0,Math.min(100,(value-1)/Math.max(1,limit-1)*100));
 return <div className="lb-quantity">
  <button className="original-loadout-step" aria-label="减少数量" disabled={locked||value<=1} onClick={()=>update(value-1)}><img src="/assets/preview-ui/carrier-controls/loadout-minus.svg" alt=""/></button>
  <div className="original-loadout-range"><input aria-label={`${label}滑条`} type="range" min={1} max={limit} value={Math.max(1,value)} disabled={locked} style={{backgroundSize:`${fill}% 4px`}} onChange={e=>update(Number(e.target.value))}/></div>
  <button className="original-loadout-step" aria-label="增加数量" disabled={locked||value>=max} onClick={()=>update(value+1)}><img src="/assets/preview-ui/carrier-controls/loadout-plus.svg" alt=""/></button>
  <input className="lb-number" aria-label={label} type="number" min={1} max={limit} value={value} disabled={locked} onChange={e=>update(Number(e.target.value))}/>
 </div>;
}
