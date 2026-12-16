export function PlanetOrderGlyph({kind}:{kind:'attack'|'defend'|'personal'}){
 if(kind!=='personal')return <img className="planet-order-art" width="32" height="32" src={`/assets/preview-ui/starmap/order-${kind}.png`} alt="" aria-hidden="true" draggable={false}/>;
 return <span className="planet-order-mark is-personal" aria-hidden="true"><svg viewBox="0 0 32 32" width="28" height="28" fill="currentColor"><path d="m16 5 3 7 8 1-6 5 2 8-7-4-7 4 2-8-6-5 8-1Z"/></svg></span>;
}
