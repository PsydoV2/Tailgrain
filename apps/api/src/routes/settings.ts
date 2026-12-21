import { historyRestoreSchema, previewRequestSchema, settingsSchema } from '@tailgrain/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { settingsJsonSchema } from '../settings/schema.ts';
import type { Deps } from './context.ts';

const saveSchema = z.object({ settings: z.unknown(), revision: z.string().max(128) });

export function registerSettingsRoutes(app: FastifyInstance, { store, search }: Deps): void {
  app.get('/settings', async () => store.response());

  app.post('/settings', async (request) => {
    const body = saveSchema.parse(request.body);
    return store.save(settingsSchema.parse(body.settings), body.revision, request.headers.origin);
  });

  app.get('/settings/schema', async () => settingsJsonSchema());

  app.get('/settings/export', async (_request, reply) => {
    reply.header('content-disposition', 'attachment; filename="tailgrain-settings.json"');
    reply.type('application/json; charset=utf-8');
    return store.exportJson();
  });

  app.post('/settings/preview', async (request) => {
    const body = previewRequestSchema.parse(request.body);
    store.assertRoot(body.source.root);
    return search.preview(body);
  });

  app.get('/settings/history', async () => ({ items: store.history() }));

  app.post('/settings/history', async (request) => {
    const body = historyRestoreSchema.parse(request.body);
    return store.restore(body.id, body.revision, request.headers.origin);
  });
}
