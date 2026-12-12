import {z} from 'zod';

const Id=z.string().min(1).max(160);
export const BookmarkWriteSchema=z.object({planetId:Id,note:z.string().trim().refine(value=>Array.from(value).length<=120,'备注最多120个字符').optional(),bookmarked:z.boolean().optional()}).strict();
export const BookmarkSchema=z.object({planetId:Id,planetName:z.string(),systemId:Id,systemName:z.string(),note:z.string(),bookmarked:z.boolean(),createdAt:z.string()});
export const BookmarksSchema=z.object({bookmarks:z.array(BookmarkSchema)});
export type Bookmark=z.infer<typeof BookmarkSchema>;

// Public, directly observable counts only. XP and invented score formulas are
// intentionally excluded from this protocol.
export const RankingCategorySchema=z.enum(['level','planets','citadels','alliancePlanets']);
export type RankingCategory=z.infer<typeof RankingCategorySchema>;
export const RankingQuerySchema=z.object({category:RankingCategorySchema.default('level'),offset:z.coerce.number().int().min(0).max(1_000_000).default(0),limit:z.coerce.number().int().min(1).max(100).default(50)}).strict();
export const RankingEntrySchema=z.object({id:Id,name:z.string(),tag:z.string().nullable(),rank:z.number().int().positive(),value:z.number().int().nonnegative()});
export const RankingsSchema=z.object({category:RankingCategorySchema,total:z.number().int().nonnegative(),offset:z.number().int().nonnegative(),limit:z.number().int().positive(),entries:z.array(RankingEntrySchema),self:RankingEntrySchema.nullable()});
export type Rankings=z.infer<typeof RankingsSchema>;
