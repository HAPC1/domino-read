import { z } from 'zod';

const cleanStringArray = z
  .array(z.union([z.string(), z.number()]).transform((v) => String(v).trim()))
  .transform((arr) => arr.filter(Boolean));

export const DailyDigestSchema = z
  .object({
    headline: z.string().trim().min(1).optional(),
    points: cleanStringArray.optional().default([]),
    summary: z.string().trim().optional(),
  })
  .refine(
    (d) => Boolean(d.headline || d.summary || d.points.length > 0),
    'DailyDigest requires at least headline, summary, or points',
  );

export const DistilledPuzzleSchema = z
  .object({
    topicTitle: z.string().trim().optional(),
    aiSummary: z.string().trim().optional(),
    insights: cleanStringArray.optional().default([]),
    tags: cleanStringArray
      .optional()
      .default([])
      .transform((arr) => arr.map((s) => s.replace(/^#/, '').trim()).filter(Boolean)),
  })
  .refine(
    (d) => Boolean(d.topicTitle || d.aiSummary || d.insights.length > 0),
    'DistilledPuzzle requires at least topicTitle, aiSummary, or insights',
  );

export const UserPreferencesSchema = z
  .object({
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
  })
  .refine((d) => d.items.length > 0, 'UserPreferences requires at least one item');

export const ChapterOutlineSchema = z
  .object({
    summary: z.string().trim().optional(),
    keyPoints: cleanStringArray.optional().default([]),
  })
  .refine(
    (d) => Boolean(d.summary || d.keyPoints.length > 0),
    'ChapterOutline requires at least summary or keyPoints',
  );
