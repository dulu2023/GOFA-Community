import {z} from 'zod';

export const RelicProductionCancelResponseSchema=z.object({
 jobId:z.string(),refunded:z.object({metal:z.literal(0),gas:z.literal(0),crystal:z.literal(0)})
});
export const RelicProductionAccelerateResponseSchema=z.object({
 jobId:z.string(),creditsSpent:z.number().int().nonnegative(),creditsRemaining:z.number().int().nonnegative(),completesAt:z.string().datetime()
});
export type RelicProductionControlResponse=z.infer<typeof RelicProductionCancelResponseSchema>|z.infer<typeof RelicProductionAccelerateResponseSchema>;
