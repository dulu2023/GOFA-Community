// The original carrier glyph points up at 0 degrees. Keep labels upright.
export function movementHeading(from:{x:number;y:number},to:{x:number;y:number}) {
  return Math.atan2(to.y-from.y,to.x-from.x)*180/Math.PI+90;
}
