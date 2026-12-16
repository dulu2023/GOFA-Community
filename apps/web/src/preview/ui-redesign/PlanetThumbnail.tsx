import './planet-thumbnail.css';

/** Preserve crystal tips while matching ordinary planets' visible diameter. */
export function PlanetThumbnail({src}:{src:string}) {
 return <img src={src} className={src.includes('/planet-focus-citadel-')?'planet-thumbnail--citadel':undefined} alt="" draggable={false}/>;
}
