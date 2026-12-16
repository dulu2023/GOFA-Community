export function durationLabel(ms:number) {
  const seconds=Math.max(0,Math.ceil(ms/1000));
  return [Math.floor(seconds/3600),Math.floor(seconds%3600/60),seconds%60].map(n=>String(n).padStart(2,"0")).join(":");
}
// Day suffix follows the displayed local clock, including midnight crossings.
export function arrivalTimeLabel(arrival:number,now:number) {
  const date=new Date(arrival),today=new Date(now);
  const day=(d:Date)=>Date.UTC(d.getFullYear(),d.getMonth(),d.getDate());
  const days=Math.max(0,Math.round((day(date)-day(today))/86_400_000));
  return `${days?`+${days}d `:''}${date.toLocaleTimeString('zh-CN',{hour12:false})}`;
}
// The Chinese movement sheet uses compact h/m/s notation, not a clock.
export function originalRemainingDuration(ms:number) {
  const seconds=Math.ceil(Math.max(0,ms)/1000);
  const hours=Math.floor(seconds/3600),minutes=Math.floor(seconds/60)%60;
  return `${hours?`${hours}h `:""}${minutes}m ${String(seconds%60).padStart(2,"0")}s`;
}
