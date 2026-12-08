import { z } from 'zod';

const cleanStringArray = z
  .array(z.union([z.string(), z.number()]).transform((v) => String(v).trim()))
  .transform((arr) => arr.filter(Boolean));

export const DailyDigestSchema = z.object({
  headline: z.string().trim().min(1).optional(),
  points: cleanStringArray.optional().default([]),
  summary: z.string().trim().optional(),
});

export const DistilledPuzzleSchema = z.object({
  topicTitle: z.string().trim().optional(),
  aiSummary: z.string().trim().optional(),
  insights: cleanStringArray.optional().default([]),
  tags: cleanStringArray
    .optional()
    .default([])
    .transform((arr) => arr.map((s) => s.replace(/^#/, '').trim()).filter(Boolean)),
});

export const UserPreferencesSchema = z.object({
  items: z
    .array(
      z.object({
        category: z
          .string()
          .optional()
          .transform((c): 'preference' | 'insight' =>
            c === 'preference' ? 'preference' : 'insight',
          ),
        content: z.string().trim().min(1),
      }),
    )
    .optional()
    .default([]),
});

export const ChapterOutlineSchema = z.object({
  summary: z.string().trim().optional(),
  keyPoints: cleanStringArray.optional().default([]),
});

export type DailyDigestPayload = z.infer<typeof DailyDigestSchema>;
export type DistilledPuzzlePayload = z.infer<typeof DistilledPuzzleSchema>;
export type UserPreferencesPayload = z.infer<typeof UserPreferencesSchema>;
export type ChapterOutlinePayload = z.infer<typeof ChapterOutlineSchema>;
