import {
 ScanMissionSchema,
 ScanMissionsLiveResponseSchema,
 ScanMissionsPageQuerySchema,
 ScanMissionsPageResponseSchema,
 type ScanMission,
 type ScanMissionLiveItem,
 type ScanMissionsLiveResponse,
 type ScanMissionsPageResponse
} from '@gofa/contracts';
import type {ApiClient} from '../../api/client.js';

export const SCAN_MISSION_PAGE_SIZE=100;
export type ActiveScanMission=ScanMissionLiveItem;
export type LiveScanMissionSummary=ScanMissionsLiveResponse;
export type ScanMissionPage=ScanMissionsPageResponse;

export async function readLiveScanMissionSummary(client:ApiClient):Promise<LiveScanMissionSummary>{
 const parsed=ScanMissionsLiveResponseSchema.safeParse(
  await client.query<unknown>('/api/scan-missions/live')
 );
 if(!parsed.success)throw new Error('扫描任务摘要响应无效');
 return parsed.data;
}

export async function readScanMission(client:ApiClient,missionId:string):Promise<ScanMission>{
 const parsed=ScanMissionSchema.safeParse(
  await client.query<unknown>(`/api/scan-missions/${encodeURIComponent(missionId)}`)
 );
 if(!parsed.success)throw new Error('扫描任务详情响应无效');
 return parsed.data;
}

export async function readScanMissionPage(client:ApiClient,{limit=SCAN_MISSION_PAGE_SIZE,cursor}:{limit?:number;cursor?:string|null}={}):Promise<ScanMissionPage>{
 const queryInput=ScanMissionsPageQuerySchema.safeParse({limit,...(cursor===undefined||cursor===null?{}:{cursor})});
 if(!queryInput.success)throw new Error('扫描任务分页参数无效');
 const query=new URLSearchParams({limit:String(queryInput.data.limit)});
 if(queryInput.data.cursor!==undefined)query.set('cursor',queryInput.data.cursor);
 const parsed=ScanMissionsPageResponseSchema.safeParse(
  await client.query<unknown>(`/api/scan-missions/v2?${query}`)
 );
 if(!parsed.success)throw new Error('扫描任务分页响应无效');
 return parsed.data;
}
