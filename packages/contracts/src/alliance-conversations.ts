import {z} from 'zod';
export const AllianceConversationSummarySchema=z.object({id:z.string(),title:z.string(),sender:z.string(),updatedAt:z.string(),unread:z.boolean(),lastSequence:z.number().int()});
export const AllianceConversationSchema=AllianceConversationSummarySchema.extend({canDelete:z.boolean().default(false),messages:z.array(z.object({id:z.string(),senderId:z.string(),sender:z.string(),body:z.string(),createdAt:z.string(),sequence:z.number().int()}))});
export const AllianceConversationCommandSchema=z.object({commandId:z.string().uuid(),conversationId:z.string().min(1).optional(),title:z.string().trim().min(1).max(100).optional(),memberIds:z.array(z.string().min(1)).max(1000).optional(),body:z.string().trim().min(1).max(5000).optional()}).strict().refine(c=>c.conversationId ? !!c.body && !c.memberIds && !c.title : !!c.title && c.memberIds !== undefined,{message:'创建对话需要名称和成员；回复需要正文'});
export type AllianceConversation= z.infer<typeof AllianceConversationSchema>;
