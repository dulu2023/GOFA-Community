import {z} from 'zod';
export const GameLinkSchema=z.object({kind:z.enum(['planet','player','alliance']),id:z.string().min(1).max(160)});
export type GameLink=z.infer<typeof GameLinkSchema>;
export const gameLink=(kind:GameLink['kind'],id:string)=>`gofa/${kind}/${encodeURIComponent(id).replaceAll('.','%2E').replaceAll(':','%3A')}`;
export function parseGameLink(value:string):GameLink|null{
 const match=/^gofa\/(planet|plante|player|alliance)\/([^\s/]+)$/.exec(value.trim());
 if(!match)return null;
 try{const id=decodeURIComponent(match[2]!);if(/[\s\x00-\x1f/\\?#]/u.test(id))return null;const result=GameLinkSchema.safeParse({kind:match[1]==='plante'?'planet':match[1],id});return result.success?result.data:null;}catch{return null;}
}
export const MailSendSchema=z.object({commandId:z.string().uuid(),to:z.string().trim().min(1).max(500),title:z.string().trim().min(1).max(120),body:z.string().trim().min(1).max(5000)}).strict();
export const MailSummarySchema=z.object({id:z.string(),senderId:z.string(),sender:z.string(),recipientId:z.string(),recipient:z.string(),title:z.string(),createdAt:z.string(),unread:z.boolean(),outgoing:z.boolean(),system:z.boolean().default(false)});
export const MailSchema=MailSummarySchema.extend({body:z.string()});
export const MailListSchema=z.object({messages:z.array(MailSummarySchema),nextCursor:z.string().nullable().default(null)});
export type PlayerMail=z.infer<typeof MailSchema>;
export const GlobalChatSendSchema=z.object({commandId:z.string().uuid(),body:z.string().trim().min(1).max(1000)}).strict();
export const GlobalChatSchema=z.object({messages:z.array(z.object({sequence:z.number().int().nonnegative(),senderId:z.string(),sender:z.string(),body:z.string(),createdAt:z.string(),affiliation:z.enum(['self','sameAlliance','diplomaticFriend','neutral','hostile']).default('neutral'),npcFaction:z.enum(['void']).nullable().default(null)})),lastSequence:z.number().int().nonnegative()});
export const AllianceChatSendSchema=GlobalChatSendSchema.extend({allianceId:z.string().min(1).max(160)}).strict();
export const AllianceChatSchema=GlobalChatSchema.extend({allianceId:z.string()});
export const SocialAttentionSchema=z.object({mailUnread:z.number().int().nonnegative(),chatUnread:z.number().int().nonnegative(),allianceChatUnread:z.number().int().nonnegative().default(0)});
export const SharedMarkWriteSchema=z.object({planetId:z.string().min(1).max(160),kind:z.enum(['attack','defend']).nullable()}).strict();
export type PlanetMarkers=z.infer<typeof PlanetMarkersSchema>;
export const PlanetMarkersSchema=z.object({canManage:z.boolean(),marks:z.array(z.object({planetId:z.string(),planetName:z.string(),systemId:z.string(),kind:z.enum(['attack','defend']),creator:z.string()}))});
