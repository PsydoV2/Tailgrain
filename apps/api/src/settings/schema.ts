import { z } from 'zod';
import { settingsSchema } from '@tailgrain/shared';

export function settingsJsonSchema(): unknown {
  return z.toJSONSchema(settingsSchema, { io: 'input' });
}
