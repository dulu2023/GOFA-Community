import {LegacyGlyph} from './LegacyGlyph.js';

/** Original 0004.png: radar/exclamation glyph with a white count to its right. */
export function OriginalTaskShortcut({count,onOpen}:{count:number;onOpen():void}){
 return <button className="legacy-task-radar" aria-label={`打开任务中心，${count}个待执行任务`} onClick={onOpen}>
  <LegacyGlyph kind="scan" size={43}/><b aria-label="待执行任务数量">{count}</b>
 </button>;
}
