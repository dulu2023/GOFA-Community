import type {Fleet} from "@gofa/contracts";
import {fleetHangarLoad,fleetTonnageLoad} from "@gofa/domain";
import {OriginalGlyph} from "../../components/original-ui/OriginalGlyph.js";
import {carrierThumbnail} from "../../preview/ui-redesign/carrier-presentation.js";

// 040.taskshiplist.bmp: identity, vessel, origin, ETA, two capacity meters.
export function FleetCandidateSummary({fleet,label,location,eta,status}:{fleet?:Fleet;label:string;location:string;eta:string;status?:string}) {
  return <span className="original-candidate-summary">
    <OriginalGlyph kind="carrierBadge" size={38}/>
    <span className="original-candidate-identity"><strong>{label}</strong>{fleet?<small>等级 {fleet.carrierLevel}</small>:null}</span>
    <span className="original-candidate-vessel">{fleet?.carrierModel==="carrierMk1"||!fleet?<OriginalGlyph kind="carrier" size={52}/>:<img src={carrierThumbnail(fleet.carrierModel)} alt=""/>}</span>
    <span className="original-candidate-location"><span>{location}</span><time>{eta}</time>{status?<small>{status}</small>:null}</span>
    <span className="original-candidate-capacity">
      <span>机库 {fleet?fleetHangarLoad(fleet.ships).toLocaleString("en-US"):"--"} / {fleet?fleet.capacity.toLocaleString("en-US"):"--"}</span>
      {fleet?<meter aria-label="机库占用" min={0} max={Math.max(1,fleet.capacity)} value={fleetHangarLoad(fleet.ships)}/>:null}
      <span>载荷 {fleet?fleetTonnageLoad(fleet).toLocaleString("en-US"):"--"} / {fleet?fleet.cargoCapacity.toLocaleString("en-US"):"--"}</span>
      {fleet?<meter aria-label="载荷占用" min={0} max={Math.max(1,fleet.cargoCapacity)} value={fleetTonnageLoad(fleet)}/>:null}
    </span>
  </span>;
}
